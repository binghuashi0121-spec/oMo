import { summarizeTripProgress } from '../domain/trip-progress';
import { summarizeCash } from '../domain/payment-cash';
import { BadRequestException, Inject, Injectable, NotFoundException, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as cloudbase from '@cloudbase/node-sdk';
import { randomUUID } from 'node:crypto';
import type { DataCategoryFilter, DataScope, Adjustment, AdminSessionRecord, AdminUserRecord, AuditRecord, Order, OrderNote, PageResult, ScenicArea, Settlement, Vehicle, VehicleCommand } from '../domain/models';
import { assertAdjustment, computeEffectiveAmount, maskPhone, normalizeOrderStatus, normalizeVehicleStatus, resolveVehicleCoordinates, toIso } from '../domain/rules';
import { categoryAmounts, categoryTotals, classifyRecord, matchesCategory, vehicleQuality, type SourceContext } from '../domain/data-quality';
import { memoryOrders, memoryScenics, memorySettlements, memoryVehicles } from './memory-seed';

type DocumentRecord = Record<string, any>;

function fareCents(yuan: unknown): number | null {
  if (typeof yuan !== 'number' || yuan < 0) return null;
  const cents = Math.round(yuan * 100);
  return Number.isSafeInteger(cents) ? cents : null;
}

@Injectable()
export class RepositoryService implements OnModuleInit {
  private readonly driver: 'memory' | 'cloudbase';
  private app: any;
  private db: any;
  private readonly scenics = structuredClone(memoryScenics);
  private readonly vehicles = structuredClone(memoryVehicles);
  private readonly orders = structuredClone(memoryOrders);
  private readonly settlements = structuredClone(memorySettlements);
  private readonly notes: OrderNote[] = [];
  private readonly adjustments: Adjustment[] = [];
  private readonly users: AdminUserRecord[] = [];
  private readonly sessions: AdminSessionRecord[] = [];
  private readonly audits: AuditRecord[] = [];
  private readonly commands: VehicleCommand[] = [];

  constructor(@Inject(ConfigService) private readonly config = new ConfigService()) {
    this.driver = this.config.get('DATA_DRIVER', 'memory') === 'cloudbase' ? 'cloudbase' : 'memory';
  }

  onModuleInit() { this.initialize(); }
  initialize() {
    if (this.driver !== 'cloudbase' || this.db) return;
    const env = this.config.get<string>('CLOUDBASE_ENV_ID');
    if (!env) throw new ServiceUnavailableException('DATA_DRIVER=cloudbase 时必须配置 CLOUDBASE_ENV_ID');
    const apiKey = this.config.get<string>('CLOUDBASE_APIKEY')?.trim();
    const secretId = this.config.get<string>('TENCENTCLOUD_SECRETID');
    const secretKey = this.config.get<string>('TENCENTCLOUD_SECRETKEY');
    const sessionToken = this.config.get<string>('TENCENTCLOUD_SESSIONTOKEN');
    if (Boolean(secretId) !== Boolean(secretKey)) throw new ServiceUnavailableException('CloudBase CAM 密钥对配置不完整');
    if (!apiKey && !(secretId && secretKey)) {
      throw new ServiceUnavailableException('CloudBase 数据驱动需要 CLOUDBASE_APIKEY 或完整 CAM 密钥对');
    }
    if (this.config.get('TCB_DISABLE_METADATA_PROBE', 'true') !== 'false') {
      try {
        // Avoid an SDK metadata lookup that can hang behind the hosting proxy.
        // CloudBase Run must receive explicit API Key injection or a CAM key pair.
        const metadataUtils = require('@cloudbase/node-sdk/dist/utils/metadata');
        metadataUtils.lookupAppId = async () => '';
      } catch (error) {
        throw new ServiceUnavailableException(`CloudBase metadata probe guard 初始化失败: ${error instanceof Error ? error.message : 'unknown'}`);
      }
    }
    const options: Record<string, string> = { env };
    if (apiKey) Object.assign(options, { accessKey: apiKey });
    else if (secretId && secretKey) {
      Object.assign(options, { secretId, secretKey });
      if (sessionToken) options.sessionToken = sessionToken;
    }
    this.app = cloudbase.init(options as any); this.db = this.app.database();
  }
  isCloudbase() { return this.driver === 'cloudbase'; }
  rawDatabase() { this.initialize(); return this.db; }

  private async all(collection: string, limit = 10_000, where?: DocumentRecord): Promise<DocumentRecord[]> {
    this.initialize();
    const rows: DocumentRecord[] = []; const pageSize = 100;
    const ref = this.db.collection(collection);
    const query = where ? ref.where(where) : ref;
    for (let skip = 0; rows.length < limit; skip += pageSize) {
      const result = await query.skip(skip).limit(Math.min(pageSize, limit - rows.length)).get();
      const page = Array.isArray(result?.data) ? result.data : result?.data ? [result.data] : [];
      rows.push(...page);
      if (page.length < pageSize) break;
    }
    return rows;
  }
  private async findDoc(collection: string, id: string, strict = false): Promise<DocumentRecord | null> {
    this.initialize();
    try { const result = await this.db.collection(collection).doc(id).get(); const data = Array.isArray(result?.data) ? result.data[0] : result?.data; return data || null; }
    catch (error) { if (strict) throw error; return null; }
  }
  private async whereOne(collection: string, condition: DocumentRecord): Promise<DocumentRecord | null> {
    this.initialize(); const result = await this.db.collection(collection).where(condition).limit(1).get(); return Array.isArray(result?.data) ? result.data[0] || null : result?.data || null;
  }
  private async add(collection: string, value: DocumentRecord) {
    this.initialize();
    const documentId = String(value._id || value.id || '').trim();
    if (documentId) {
      const { _id, ...document } = value;
      await this.db.collection(collection).doc(documentId).set(document);
      return documentId;
    }
    const result = await this.db.collection(collection).add(value);
    return result?.id || result?._id;
  }
  private async update(collection: string, id: string, value: DocumentRecord) { this.initialize(); await this.db.collection(collection).doc(id).update(value); }
  private async remove(collection: string, id: string) { this.initialize(); await this.db.collection(collection).doc(id).remove(); }

  async ping() { if (!this.isCloudbase()) return { ok: true, latencyMs: 1 }; const started = Date.now(); try { await this.db.collection('scenic_areas').limit(1).get(); return { ok: true, latencyMs: Date.now() - started }; } catch (error) { return { ok: false, latencyMs: Date.now() - started, message: error instanceof Error ? error.message : 'CloudBase probe failed' }; } }

  private async sourceContext(): Promise<SourceContext> {
    if (!this.isCloudbase()) return { testScenicIds: new Set(), testVehicleIds: new Set(), memoryFixture: true };
    const [scenics, vehicles] = await Promise.all([this.all('scenic_areas'), this.all('vehicles')]);
    const context: SourceContext = { testScenicIds: new Set(), testVehicleIds: new Set() };
    for (const scenic of scenics) {
      if (classifyRecord(scenic, context).dataCategory === 'test') context.testScenicIds.add(String(scenic._id || scenic.id));
    }
    for (const vehicle of vehicles) {
      if (classifyRecord(vehicle, context).dataCategory === 'test') {
        for (const identity of [vehicle._id, vehicle.id, vehicle.ugvID, vehicle.vehicleNo]) {
          if (identity) context.testVehicleIds.add(String(identity));
        }
      }
    }
    return context;
  }

  async listScenicAreas(dataScope: DataScope = 'all', dataCategory?: DataCategoryFilter): Promise<ScenicArea[]> {
    const docs = this.isCloudbase() ? await this.all('scenic_areas') : this.scenics;
    if (!docs.length && !dataCategory) return dataScope === 'live' ? [] : structuredClone(memoryScenics);
    const context = dataCategory ? await this.sourceContext() : undefined;
    const rows: ScenicArea[] = docs.map((doc: DocumentRecord) => {
      // The SDK geometry's toJSON preserves LineString coordinates. structuredClone does not.
      const routeGeoJson = JSON.parse(JSON.stringify(doc.routeGeoJson || { type: 'FeatureCollection', features: [] }));
      const id = String(doc._id || doc.id);
      const preset = memoryScenics.find(item => item.id === id);
      const routeSource: ScenicArea['routeSource'] = preset && JSON.stringify((preset.routeGeoJson as any).features.map((item: any) => item.geometry)) === JSON.stringify(routeGeoJson.features?.map((item: any) => item.geometry)) ? 'preset' : 'unverified';
      return {
        id, name: doc.name, shortName: doc.shortName || doc.name,
        status: doc.status === 'maintenance' ? 'maintenance' : 'active',
        centerGcj02: doc.centerGcj02, zoom: Number(doc.zoom || 16), routeGeoJson, isDemo: Boolean(doc.isDemo),
        ...(context ? { ...classifyRecord(doc, context), routeSource, routeVerification: 'pending' as const } : {}),
      };
    });
    // The scenic registry is independent from the selected business-record category.
    if (!this.isCloudbase() && dataScope === 'live') return [];
    return dataScope === 'live' ? rows.filter(row => !row.isDemo) : rows;
  }

  async requireScenic(id: string, dataScope: DataScope = 'all', dataCategory?: DataCategoryFilter) {
    const found = (await this.listScenicAreas(dataScope, dataCategory)).find(item => item.id === id);
    if (!found) throw new NotFoundException('景区不存在或不可访问');
    return found;
  }

  private isDemoRecord(row: { isDemo?: boolean; paymentProvider?: string; paymentStatus?: string }) {
    return Boolean(row.isDemo || row.paymentProvider === 'demo' || row.paymentStatus?.startsWith('demo_'));
  }

  private async filterDataScope<T extends { scenicAreaId: string; isDemo?: boolean }>(rows: T[], dataScope: DataScope): Promise<T[]> {
    if (dataScope === 'all') return rows;
    const scenicIds = new Set((await this.listScenicAreas('live')).map(item => item.id));
    return rows.filter(row => scenicIds.has(row.scenicAreaId) && !this.isDemoRecord(row));
  }

  private normalizeVehicle(doc: DocumentRecord): Vehicle {
    const id = String(doc._id || doc.id || doc.ugvID || doc.vehicleId); const latest=doc.latestPayload?.payload||doc.statusInfo||doc.payload||{}; const coordinates=resolveVehicleCoordinates(doc);
    return { id, scenicAreaId: doc.scenicAreaId || 'tianmashan', vehicleNo: String(doc.vehicleNo || doc.ugvID || id), status: normalizeVehicleStatus(doc.status || doc.businessStatus || doc.runtimeStatus || latest.status), batteryPercent: Number(doc.batteryPercent ?? doc.electiricQuantity ?? doc.battery ?? latest.electiricQuantity ?? latest.battery ?? 0), heartbeatAt: toIso(doc.heartbeatAt || doc.lastReportAt || doc.lastMessageAt || doc.updateTime || doc.updatedAt), positionWgs84: coordinates.positionWgs84, positionGcj02: coordinates.positionGcj02, activeOrderId: doc.activeOrderId || doc.tripId, speedKph: Number(doc.speedKph ?? doc.speed ?? latest.speed ?? 0), isDemo: this.isDemoRecord(doc) };
  }
  async listVehicles(scenicAreaId: string, dataScope: DataScope = 'all', dataCategory?: DataCategoryFilter): Promise<Vehicle[]> {
    await this.requireScenic(scenicAreaId, dataScope, dataCategory);
    const raw = this.isCloudbase() ? await this.all('vehicles') : this.vehicles;
    const context = dataCategory ? await this.sourceContext() : undefined;
    const rows = await Promise.all(raw.filter(doc => (doc.scenicAreaId || 'tianmashan') === scenicAreaId).map(async doc => {
      const row = this.isCloudbase() ? this.normalizeVehicle(doc) : structuredClone(doc as Vehicle);
      if (this.isCloudbase() && row.activeOrderId) {
        const trip = await this.findDoc('trips', row.activeOrderId, true);
        if (trip && normalizeOrderStatus(trip.status) === 'active' && (trip.scenicAreaId || 'tianmashan') === row.scenicAreaId &&
            [row.id, row.vehicleNo].includes(String(trip.vehicleId || trip.ugvID || ''))) {
          row.tripProgress = (await this.orderWithRuntime(trip)).tripProgress;
        }
      }
      if (!context) return row;
      const quality = vehicleQuality(doc);
      return { ...row, ...classifyRecord(doc, context), communication: quality.communication,
        telemetryQuality: quality.telemetryQuality, speedKph: quality.measuredSpeedKph ?? row.speedKph };
    }));
    const filtered = await this.filterDataScope(rows.filter(item => item.scenicAreaId === scenicAreaId), dataScope);
    return structuredClone(filtered.filter(item => matchesCategory(item, dataCategory)));
  }

  private cents(doc: DocumentRecord) { const directRaw=doc.originalAmountCents ?? doc.totalAmountCents ?? doc.amountCents; const direct = directRaw === null || directRaw === undefined || directRaw === '' ? Number.NaN : Number(directRaw); if (Number.isFinite(direct)) return Math.round(direct); return Math.round(Number(doc.totalFee ?? doc.actualFee ?? doc.amount ?? doc.total ?? doc.fee?.total ?? doc.cost ?? 0) * 100); }
  private normalizeOrder(doc: DocumentRecord): Order {
    const id = String(doc._id || doc.id || doc.tripId); const startAt = doc.startAt || doc.startTime; const endAt = doc.endAt || doc.endTime; const duration = Number(doc.durationMinutes ?? (startAt && endAt ? (new Date(toIso(endAt)).getTime() - new Date(toIso(startAt)).getTime()) / 60_000 : 0)); const distanceKm = Number(doc.distanceKm ?? doc.totalKm ?? doc.distance ?? (Number(doc.distanceMeters ?? doc.total_metre ?? 0) / 1000)); const original = this.cents(doc);
    return { id, scenicAreaId: doc.scenicAreaId || 'tianmashan', orderNo: String(doc.orderNo || doc.tripNo || id), userMasked: doc.userMasked || maskPhone(doc.phone || doc.userPhone || doc.openid), vehicleId: String(doc.vehicleId || doc.ugvID || ''), vehicleNo: String(doc.vehicleNo || doc.ugvID || ''), status: normalizeOrderStatus(doc.status), startAt: startAt ? toIso(startAt) : undefined, endAt: endAt ? toIso(endAt) : undefined, createdAt: toIso(doc.createdAt || doc.createTime), distanceKm: Number(distanceKm.toFixed(2)), durationMinutes: Math.max(0, Math.round(duration)), originalAmountCents: original, effectiveAmountCents: original, noteCount: 0, isDemo: this.isDemoRecord(doc) };
  }
  private async orderWithRuntime(doc: DocumentRecord): Promise<Order> {
    const order = this.normalizeOrder(doc);
    // Completed/cancelled orders retain their finalized values. Runtime data is
    // only a read-time projection; it never changes billing or stored orders.
    if (order.status !== 'active') return order;
    const startedAt = order.startAt ? Date.parse(order.startAt) : Number.NaN;
    if (Number.isFinite(startedAt)) order.durationMinutes = Math.max(0, Math.floor((Date.now() - startedAt) / 60_000));
    if (!doc.runtimeId) return order;
    const runtime = await this.findDoc('trip_runtime', String(doc.runtimeId), true);
    if (!runtime || runtime.tripId !== order.id ||
        (runtime.scenicAreaId && runtime.scenicAreaId !== order.scenicAreaId) ||
        (runtime.openid && doc.openid && runtime.openid !== doc.openid)) return order;
    order.tripProgress = summarizeTripProgress(runtime);
    const value = runtime.distanceMetersRaw;
    const meters = typeof value === 'number' || (typeof value === 'string' && value.trim()) ? Number(value) : Number.NaN;
    if (Number.isFinite(meters) && meters >= 0) order.distanceKm = Number((meters / 1000).toFixed(2));
    return order;
  }
  async listOrders(input: { scenicAreaId?: string; keyword?: string; status?: string; page: number; pageSize: number; dataScope?: DataScope; dataCategory?: DataCategoryFilter }): Promise<PageResult<Order>> {
    if (input.scenicAreaId && input.scenicAreaId !== 'all') await this.requireScenic(input.scenicAreaId, input.dataScope, input.dataCategory);
    const raw = this.isCloudbase() ? await this.all('trips') : this.orders;
    const context = input.dataCategory ? await this.sourceContext() : undefined;
    const notes = this.isCloudbase() ? await this.all('admin_order_notes') : this.notes;
    const settlements = await this.allSettlements('all', input.dataCategory, context, raw);
    const testOrderIds = new Set(settlements.filter(item => item.dataCategory === 'test').map(item => item.orderId));
    const acceptanceOrderIds = new Set(settlements.filter(item => item.dataCategory === 'acceptance').map(item => item.orderId));
    let rows = await Promise.all(raw.map(async doc => {
      const row = this.isCloudbase() ? await this.orderWithRuntime(doc) : structuredClone(doc as Order);
      const settlement = settlements.find(item => item.orderId === row.id);
      const linked = testOrderIds.has(row.id) ? { dataCategory: 'test' as const, categoryReason: '关联测试结算' }
        : acceptanceOrderIds.has(row.id) ? { dataCategory: 'acceptance' as const, categoryReason: '关联资金验收结算' } : undefined;
      return { ...row, effectiveAmountCents: settlement?.effectiveAmountCents ?? row.originalAmountCents,
        noteCount: notes.filter(item => item.orderId === row.id).length, ...(context ? classifyRecord(doc, context, linked) : {}) };
    }));
    rows = await this.filterDataScope(rows, input.dataScope || 'all');
    if (input.dataScope === 'live') {
      const demoOrders = new Set(settlements.filter(item => this.isDemoRecord(item)).map(item => item.orderId));
      rows = rows.filter(item => !demoOrders.has(item.id));
    }
    if (input.scenicAreaId && input.scenicAreaId !== 'all') rows = rows.filter((item) => item.scenicAreaId === input.scenicAreaId);
    if (input.status) rows = rows.filter((item) => item.status === normalizeOrderStatus(input.status));
    if (input.keyword) { const keyword = input.keyword.toLowerCase(); rows = rows.filter((item) => [item.orderNo, item.vehicleNo, item.userMasked].some((value) => value.toLowerCase().includes(keyword))); }
    const totals = input.dataCategory ? categoryTotals(rows) : undefined;
    rows = rows.filter(item => matchesCategory(item, input.dataCategory));
    rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const start = (input.page - 1) * input.pageSize;
    return { items: rows.slice(start, start + input.pageSize), total: rows.length, page: input.page, pageSize: input.pageSize,
      ...(totals ? { categoryTotals: totals } : {}) };
  }
  async findOrder(id: string, dataScope: DataScope = 'all', dataCategory?: DataCategoryFilter): Promise<Order | null> {
    const row = this.isCloudbase() ? await this.findDoc('trips', id, Boolean(dataCategory)) : this.orders.find(item => item.id === id);
    if (!row) return null;
    const order = this.isCloudbase() ? await this.orderWithRuntime(row) : structuredClone(row as Order);
    const context = dataCategory ? await this.sourceContext() : undefined;
    const settlements = await this.allSettlements('all', dataCategory, context);
    const settlement = settlements.find(item => item.orderId === id);
    const linkedTest = settlements.some(item => item.orderId === id && item.dataCategory === 'test');
    const linkedAcceptance = settlements.some(item => item.orderId === id && item.dataCategory === 'acceptance');
    if (context) Object.assign(order, classifyRecord(row, context, linkedTest
      ? { dataCategory: 'test', categoryReason: '关联测试结算' }
      : linkedAcceptance ? { dataCategory: 'acceptance', categoryReason: '关联资金验收结算' } : undefined));
    if (!matchesCategory(order, dataCategory)) return null;
    if (dataScope === 'live') {
      if (settlement && this.isDemoRecord(settlement)) return null;
      if (!(await this.filterDataScope([order], dataScope)).length) return null;
    }
    const notes = await this.listOrderNotes(id);
    return { ...order, notes, noteCount: notes.length, effectiveAmountCents: settlement?.effectiveAmountCents ?? order.originalAmountCents };
  }
  async listOrderNotes(orderId: string): Promise<OrderNote[]> { const rows = this.isCloudbase() ? await this.all('admin_order_notes') : this.notes; return structuredClone(rows.filter((item: any) => item.orderId === orderId).map((item: any) => ({ ...item, id: item.id || item._id, createdAt: toIso(item.createdAt) }))); }
  async appendOrderNote(value: Omit<OrderNote, 'id'>): Promise<OrderNote> { const note = { ...value, id: randomUUID() }; if (this.isCloudbase()) await this.add('admin_order_notes', { ...note, _id: note.id }); else this.notes.push(note); return structuredClone(note); }

  async deleteOrderNote(input: { orderId: string; noteId: string; scenicAreaId: string; actorId: string; requestId: string }): Promise<void> {
    const auditFor = (note: OrderNote): AuditRecord => {
      if (note.orderId !== input.orderId || (note.scenicAreaId && note.scenicAreaId !== input.scenicAreaId)) {
        throw new NotFoundException('备注不存在或不属于当前订单');
      }
      return {
        id: randomUUID(),
        actorId: input.actorId,
        action: 'order.note_deleted',
        targetType: 'order',
        targetId: input.orderId,
        scenicAreaId: input.scenicAreaId,
        requestId: input.requestId,
        detail: { noteId: input.noteId, contentLength: String(note.content || '').length },
        createdAt: new Date().toISOString(),
      };
    };

    if (!this.isCloudbase()) {
      const index = this.notes.findIndex(note => note.id === input.noteId);
      if (index < 0) return;
      const audit = auditFor(this.notes[index]);
      this.audits.push(audit);
      this.notes.splice(index, 1);
      return;
    }

    this.initialize();
    await this.db.runTransaction(async (transaction: any) => {
      const orderResult = await transaction.collection('trips').doc(input.orderId).get();
      const orderDoc = Array.isArray(orderResult?.data) ? orderResult.data[0] : orderResult?.data;
      if (!orderDoc || this.normalizeOrder(orderDoc).scenicAreaId !== input.scenicAreaId) {
        throw new NotFoundException('订单不存在或不属于当前景区');
      }
      const collection = transaction.collection('admin_order_notes');
      const noteResult = await collection.doc(input.noteId).get();
      let note = Array.isArray(noteResult?.data) ? noteResult.data[0] : noteResult?.data;
      if (!note) {
        const legacyResult = await collection.where({ id: input.noteId }).limit(2).get();
        const matches = legacyResult?.data || [];
        if (matches.length > 1) throw new BadRequestException('备注标识重复，请刷新后重试');
        note = matches[0];
      }
      if (!note) return;
      const audit = auditFor(note);
      await transaction.collection('admin_audit_logs').doc(audit.id).set(audit);
      await collection.doc(note._id || note.id || input.noteId).remove();
    });
  }

  private normalizeAdjustment(item: DocumentRecord): Adjustment { return { ...item, id: item.id || item._id, createdAt: toIso(item.createdAt), amountCents: Number(item.amountCents) } as Adjustment; }
  private async allAdjustments() { const rows = this.isCloudbase() ? await this.all('financial_adjustments') : this.adjustments; return rows.map((item: any) => this.normalizeAdjustment(item)); }
  private normalizeSettlement(doc: DocumentRecord): Settlement {
    const original = this.cents(doc);
    const rawPaymentStatus = String(doc.paymentStatus || doc.payStatus || '').toLowerCase();
    const real = doc.paymentProvider === 'wechat' && Boolean(doc.paymentId) && !rawPaymentStatus.startsWith('demo_');
    const paymentStatus: Settlement['paymentStatus'] = real ? (rawPaymentStatus === 'paid' ? 'paid' : 'pending_payment') : rawPaymentStatus === 'demo_pending' || rawPaymentStatus === 'pending' || rawPaymentStatus === 'unpaid'
      ? 'demo_pending'
      : rawPaymentStatus === 'demo_refunded' || rawPaymentStatus === 'refunded'
        ? 'demo_refunded'
        : 'demo_paid';
    const fare = doc.fee ? {
      timeCents: fareCents(doc.fee.timeFee?.amount),
      distanceCents: fareCents(doc.fee.distanceFee?.amount),
      parkingCents: fareCents(doc.fee.parkingFee?.amount),
    } : undefined;
    const simulationPaidCents = doc.simulation === true && doc.paymentProvider === 'demo'
      && Number.isSafeInteger(doc.actualPaidFen) && doc.actualPaidFen >= 0 ? doc.actualPaidFen : undefined;
    return {
      id: String(doc._id || doc.id || doc.settlementId), scenicAreaId: doc.scenicAreaId || 'tianmashan',
      orderId: String(doc.orderId || doc.tripId || ''), orderNo: String(doc.orderNo || doc.tripNo || doc.orderId || doc.tripId || ''),
      originalAmountCents: original, adjustmentAmountCents: 0, effectiveAmountCents: original, fare, simulationPaidCents,
      paymentStatus, settledAt: toIso(doc.settledAt || doc.endTime || doc.createdAt || doc.createTime),
      isDemo: Boolean(doc.isDemo) || !real, paymentProvider: real ? 'wechat' : 'demo',
      paymentId: real ? doc.paymentId : undefined, transactionId: real ? doc.transactionId : undefined,
      refundStatus: real ? doc.refundStatus : undefined,
    };
  }
  private async allSettlements(dataScope: DataScope = 'all', dataCategory?: DataCategoryFilter, source?: SourceContext, rawOrders?: DocumentRecord[]): Promise<Settlement[]> {
    const raw = this.isCloudbase() ? await this.all('trip_settlements') : this.settlements;
    const context = dataCategory ? source || await this.sourceContext() : undefined;
    const orders: DocumentRecord[] = context ? rawOrders || (this.isCloudbase() ? await this.all('trips') : this.orders) : [];
    const classifiedOrders = new Map(orders.map(doc => [String(doc._id || doc.id || doc.tripId), context ? classifyRecord(doc, context) : undefined]));
    const normalized = raw.map(doc => {
      const row = this.isCloudbase() ? this.normalizeSettlement(doc) : structuredClone(doc as Settlement);
      const linked = classifiedOrders.get(row.orderId);
      return { ...row, ...(context ? classifyRecord(doc, context, linked && {
        dataCategory: linked.dataCategory, categoryReason: linked.dataCategory === 'test' ? '关联测试订单' : '关联资金验收订单',
      }) : {}) };
    });
    const rows = await this.filterDataScope(normalized, dataScope);
    const adjustments = await this.allAdjustments();
    return rows.map(item => {
      const own = adjustments.filter(adjustment => adjustment.settlementId === item.id);
      const effective = computeEffectiveAmount(item.originalAmountCents, own);
      return { ...item, adjustments: own, adjustmentAmountCents: effective - item.originalAmountCents, effectiveAmountCents: effective };
    });
  }

  async listSettlements(input: { scenicAreaId?: string; keyword?: string; page: number; pageSize: number; dataScope?: DataScope; dataCategory?: DataCategoryFilter }): Promise<PageResult<Settlement>> {
    if (input.scenicAreaId && input.scenicAreaId !== 'all') await this.requireScenic(input.scenicAreaId, input.dataScope, input.dataCategory);
    let rows = await this.allSettlements(input.dataScope, input.dataCategory);
    if (input.scenicAreaId && input.scenicAreaId !== 'all') rows = rows.filter(item => item.scenicAreaId === input.scenicAreaId);
    if (input.keyword) rows = rows.filter(item => item.orderNo.toLowerCase().includes(input.keyword!.toLowerCase()));
    const metadata = input.dataCategory ? { categoryTotals: categoryTotals(rows), categoryAmounts: categoryAmounts(rows) } : {};
    rows = rows.filter(item => matchesCategory(item, input.dataCategory));
    rows.sort((a, b) => b.settledAt.localeCompare(a.settledAt));
    const start = (input.page - 1) * input.pageSize;
    return { items: rows.slice(start, start + input.pageSize), total: rows.length, page: input.page, pageSize: input.pageSize, ...metadata };
  }
  async acceptanceCashOrder(outTradeNo: string, scopedArea?: string) {
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(outTradeNo)) throw new BadRequestException('请输入完整商户支付单号');
    if (!this.isCloudbase()) return null;
    const scope = scopedArea && scopedArea !== 'all' ? { scenicAreaId: scopedArea } : {};
    const payments = await this.all('payment_orders', 2, { ...scope, outTradeNo, provider: 'wechat', kind: 'payment_acceptance' });
    if (!payments.length) return null;
    if (payments.length !== 1) throw new ServiceUnavailableException('该商户支付单号对应多条记录，请核对台账');
    const [payment] = payments;
    const refunds = await this.all('payment_refunds', 10001, { paymentId: payment._id, scenicAreaId: payment.scenicAreaId });
    if (refunds.length > 10000) throw new ServiceUnavailableException('退款记录超出核对范围');
    return summarizeCash(payments as any, refunds as any).records[0];
  }

  async paymentCash(scopedArea?: string, dataCategory?: DataCategoryFilter) {
    if (!this.isCloudbase()) return summarizeCash([], []);
    // Missing collections are a deployment error, not evidence of zero real money.
    const [allPayments, allRefunds] = await Promise.all([this.all('payment_orders', 10001), this.all('payment_refunds', 10001)]);
    const scope = (rows: DocumentRecord[]) => rows.filter(row => !scopedArea || scopedArea === 'all' || row.scenicAreaId === scopedArea);
    const payments = scope(allPayments);
    const refunds = scope(allRefunds);
    const truncated = allPayments.length > 10000 || allRefunds.length > 10000;
    if (!dataCategory) return summarizeCash(payments as any, refunds as any, truncated);
    const context = await this.sourceContext();
    const orders = await this.listOrders({ scenicAreaId: scopedArea, dataCategory: 'all', page: 1, pageSize: 10_000 });
    const linked = new Map(orders.items.map(row => [row.id, row]));
    const classified = payments.map(row => Object.assign({}, row, classifyRecord(row, context, linked.get(String(row.tripId)) as any)));
    const selected = classified.filter(row => matchesCategory(row, dataCategory));
    const ids = new Set(selected.map(row => row._id));
    const result = summarizeCash(selected as any, dataCategory === 'all' ? refunds as any : refunds.filter(row => ids.has(row.paymentId)) as any, truncated);
    const categories = new Map(classified.map(row => [row._id, row]));
    return { ...result, categoryTotals: categoryTotals(classified.filter(row => row.provider === 'wechat')),
      records: result.records.map(row => ({ ...row, dataCategory: categories.get(row.paymentId)?.dataCategory,
        categoryReason: categories.get(row.paymentId)?.categoryReason })) };

  }
  async findSettlement(id: string, dataScope: DataScope = 'all', dataCategory?: DataCategoryFilter) { return (await this.allSettlements(dataScope, dataCategory)).find(item => item.id === id && matchesCategory(item, dataCategory)) || null; }
  async findAdjustmentByIdempotency(idempotencyKey: string) { return (await this.allAdjustments()).find((item) => item.idempotencyKey === idempotencyKey) || null; }
  async appendAdjustmentInvariant(value: Omit<Adjustment, 'id'>): Promise<{ adjustment: Adjustment; beforeAmountCents: number; afterAmountCents: number; duplicate: boolean }> {
    const evaluate = (settlement: Settlement, adjustments: Adjustment[], duplicate?: Adjustment | null) => {
      const beforeAmountCents = computeEffectiveAmount(settlement.originalAmountCents, adjustments);
      if (duplicate) {
        if (duplicate.settlementId !== settlement.id) throw new BadRequestException('幂等键已用于其他结算');
        const sameRequest = duplicate.type === value.type
          && duplicate.amountCents === value.amountCents
          && duplicate.reason === value.reason
          && (duplicate.reversedAdjustmentId || '') === (value.reversedAdjustmentId || '');
        if (!sameRequest) throw new BadRequestException('幂等键已用于不同的调账请求');
        return { adjustment: duplicate, beforeAmountCents, afterAmountCents: beforeAmountCents, duplicate: true };
      }
      let signedAmountCents = value.amountCents;
      if (value.type === 'reversal') {
        const source = adjustments.find((item) => item.id === value.reversedAdjustmentId);
        if (!source || source.type === 'reversal') throw new NotFoundException('可撤销的原调账流水不存在');
        if (adjustments.some((item) => item.reversedAdjustmentId === source.id)) throw new BadRequestException('该调账流水已经撤销');
        signedAmountCents = -source.amountCents;
      } else if (value.reversedAdjustmentId) {
        throw new BadRequestException('只有撤销流水可以引用原调账流水');
      }
      const afterAmountCents = assertAdjustment(settlement.originalAmountCents, adjustments, signedAmountCents);
      const adjustment: Adjustment = { ...value, amountCents: signedAmountCents, id: randomUUID() };
      return { adjustment, beforeAmountCents, afterAmountCents, duplicate: false };
    };

    if (!this.isCloudbase()) {
      const settlement = this.settlements.find((item) => item.id === value.settlementId);
      if (!settlement) throw new NotFoundException('结算不存在');
      const own = this.adjustments.filter((item) => item.settlementId === settlement.id);
      const duplicate = this.adjustments.find((item) => item.idempotencyKey === value.idempotencyKey);
      const result = evaluate(settlement, own, duplicate);
      if (!result.duplicate) this.adjustments.push(result.adjustment);
      return structuredClone(result);
    }

    this.initialize();
    try {
      return await this.db.runTransaction(async (transaction: any) => {
      const settlementResult = await transaction.collection('trip_settlements').doc(value.settlementId).get();
      const settlementDoc = Array.isArray(settlementResult?.data) ? settlementResult.data[0] : settlementResult?.data;
      if (!settlementDoc) throw new NotFoundException('结算不存在');
      const settlement = this.normalizeSettlement(settlementDoc);
      if (settlement.scenicAreaId !== value.scenicAreaId) throw new BadRequestException('调账景区与结算不一致');

      const adjustmentResult = await transaction.collection('financial_adjustments').where({ settlementId: value.settlementId }).limit(1000).get();
      const duplicateResult = await transaction.collection('financial_adjustments').where({ idempotencyKey: value.idempotencyKey }).limit(1).get();
      const adjustmentRows = Array.isArray(adjustmentResult?.data) ? adjustmentResult.data : adjustmentResult?.data ? [adjustmentResult.data] : [];
      if (adjustmentRows.length >= 1000) throw new BadRequestException('单笔结算调账流水已超过安全上限');
      const adjustments = adjustmentRows.map((item: DocumentRecord) => this.normalizeAdjustment(item));
      const duplicateDoc = Array.isArray(duplicateResult?.data) ? duplicateResult.data[0] : duplicateResult?.data;
      const result = evaluate(settlement, adjustments, duplicateDoc ? this.normalizeAdjustment(duplicateDoc) : null);
      if (result.duplicate) return result;

      const { id, ...document } = result.adjustment;
      await transaction.collection('financial_adjustments').doc(id).set(document);
      // This derived-only update makes concurrent adjustments conflict and retry while
      // preserving every original settlement amount field unchanged.
      await transaction.collection('trip_settlements').doc(settlement.id).update({
        adminEffectiveAmountCents: result.afterAmountCents,
        adminAdjustmentVersion: adjustments.length + 1,
        adminAdjustedAt: result.adjustment.createdAt,
      });
      return result;
      });
    } catch (error) {
      // A concurrent request for the same idempotency key may lose at the unique
      // index after the transaction read. Re-read and return the committed row.
      const duplicateDoc = await this.whereOne('financial_adjustments', { idempotencyKey: value.idempotencyKey }).catch(() => null);
      if (!duplicateDoc) throw error;
      const settlement = await this.findSettlement(value.settlementId);
      if (!settlement) throw error;
      return evaluate(settlement, settlement.adjustments || [], this.normalizeAdjustment(duplicateDoc));
    }
  }

  async findAdminByUsername(username: string): Promise<AdminUserRecord | null> { const row = this.isCloudbase() ? await this.whereOne('admin_users', { username }) : this.users.find((item) => item.username === username); return row ? { ...(row as any), id: (row as any).id || (row as any)._id } : null; }
  async findAdminById(id: string): Promise<AdminUserRecord | null> { const row = this.isCloudbase() ? await this.findDoc('admin_users', id) : this.users.find((item) => item.id === id); return row ? { ...(row as any), id: (row as any).id || (row as any)._id } : null; }
  async createAdmin(value: AdminUserRecord) { if (this.isCloudbase()) await this.add('admin_users', { ...value, _id: value.id }); else this.users.push(structuredClone(value)); }
  async updateAdmin(id: string, value: Partial<AdminUserRecord>) { if (this.isCloudbase()) await this.update('admin_users', id, value); else { const found = this.users.find((item) => item.id === id); if (found) Object.assign(found, value); } }
  async createSession(value: AdminSessionRecord) { if (this.isCloudbase()) await this.add('admin_sessions', { ...value, _id: value.id }); else this.sessions.push(structuredClone(value)); }
  async findSessionByTokenHash(tokenHash: string): Promise<AdminSessionRecord | null> { const row = this.isCloudbase() ? await this.whereOne('admin_sessions', { tokenHash }) : this.sessions.find((item) => item.tokenHash === tokenHash); return row ? { ...(row as any), id: (row as any).id || (row as any)._id } : null; }
  async touchSession(id: string, lastSeenAt: string) { if (this.isCloudbase()) await this.update('admin_sessions', id, { lastSeenAt }); else { const found = this.sessions.find((item) => item.id === id); if (found) found.lastSeenAt = lastSeenAt; } }
  async deleteSession(id: string) { if (this.isCloudbase()) await this.remove('admin_sessions', id); else { const index = this.sessions.findIndex((item) => item.id === id); if (index >= 0) this.sessions.splice(index, 1); } }
  async addAudit(value: AuditRecord) { if (this.isCloudbase()) await this.add('admin_audit_logs', { ...value, _id: value.id }); else this.audits.push(structuredClone(value)); }
  getMemoryAudits() { return structuredClone(this.audits); }

  async findCommandByIdempotency(idempotencyKey: string) { const rows = this.isCloudbase() ? await this.all('vehicle_commands') : this.commands; const row = rows.find((item: any) => item.idempotencyKey === idempotencyKey); return row ? { ...row, id: (row as any).id || (row as any)._id } as VehicleCommand : null; }
  async appendCommand(value: VehicleCommand) { if (this.isCloudbase()) await this.add('vehicle_commands', { ...value, _id: value.id }); else this.commands.unshift(structuredClone(value)); }
  async updateCommand(id: string, value: Partial<VehicleCommand>) { if (this.isCloudbase()) await this.update('vehicle_commands', id, value); else { const found = this.commands.find((item) => item.id === id); if (found) Object.assign(found, value); } }
  async listCommands(scenicAreaId?: string) { const rows = this.isCloudbase() ? await this.all('vehicle_commands') : this.commands; return structuredClone(rows.map((item: any) => ({ ...item, id: item.id || item._id })).filter((item: any) => !scenicAreaId || scenicAreaId === 'all' || item.scenicAreaId === scenicAreaId).sort((a: any,b: any) => b.createdAt.localeCompare(a.createdAt)).slice(0,100)) as VehicleCommand[]; }
}
