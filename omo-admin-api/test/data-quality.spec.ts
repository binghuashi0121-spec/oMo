import { normalizeOrderStatus } from '../src/domain/rules';
import { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import { RepositoryService } from '../src/database/repository.service';
import { OverviewService } from '../src/business/overview.service';
import { SystemService } from '../src/business/system.service';
import { classifyRecord, vehicleQuality } from '../src/domain/data-quality';
import { memoryScenics } from '../src/database/memory-seed';

const now = Date.parse('2026-11-10T02:50:00Z');
const context = { testScenicIds: new Set(['demo']), testVehicleIds: new Set(['sim-db-id']) };

function snapshotRepository() {
  const timestamp = new Date(now).toISOString();
  const rows: Record<string, any[]> = {
    scenic_areas: [{ ...structuredClone(memoryScenics[0]), _id: 'tianmashan' }],
    vehicles: [{ _id: 'car-id', ugvID: 'OMO_0008', scenicAreaId: 'tianmashan', status: 'available',
      lastReportAt: '2026-11-09T14:23:58.193Z', batteryPercent: 45.238101959, speedKph: null, speed: null,
      telemetrySpeedUnit: 'unknown', rawSpeed: 0, positionGcj02: { latitude: 28.17047, longitude: 112.94684 } }],
    trips: Array.from({ length: 49 }, (_, index) => ({ _id: `trip-${index}`, scenicAreaId: 'tianmashan',
      ugvID: [0, 6].includes(index) ? 'OMO_SIM_0001' : 'OMO_0008', status: index < 6 ? 'completed' : 'cancelled',
      createdAt: timestamp, endAt: timestamp, orderNo: `ORDER-${index}` })),
    trip_settlements: Array.from({ length: 6 }, (_, index) => ({ _id: `settlement-${index}`, scenicAreaId: 'tianmashan',
      tripId: `trip-${index}`, paymentStatus: 'demo_paid', originalAmountCents: 1100, settledAt: timestamp })),
    financial_adjustments: [], admin_order_notes: [], payment_orders: [], payment_refunds: [],
  };
  const repository = new RepositoryService(new ConfigService({ DATA_DRIVER: 'memory' }));
  vi.spyOn(repository, 'isCloudbase').mockReturnValue(true);
  const all = vi.spyOn(repository as any, 'all').mockImplementation(async (...args: unknown[]) => rows[String(args[0])] || []);
  vi.spyOn(repository as any, 'findDoc').mockImplementation(async (...args: unknown[]) => rows[String(args[0])]?.find(row => row._id === args[1]) || null);
  return { repository, rows, all };
}

describe('raw source evidence', () => {
  it('never upgrades unmarked or merely paid records into verified business', () => {
    for (const raw of [{}, { paymentProvider: 'wechat', paymentId: 'p', paymentStatus: 'paid' }, { dataCategory: 'business', verified: true }]) {
      expect(classifyRecord(raw, context).dataCategory).toBe('unverified');
    }
    expect(classifyRecord({ kind: 'payment_acceptance' }, context).dataCategory).toBe('acceptance');
    expect(classifyRecord({ scenicAreaId: 'demo' }, context).dataCategory).toBe('test');
    expect(classifyRecord({ vehicleId: 'sim-db-id' }, context).dataCategory).toBe('test');
    expect(classifyRecord({ ugvID: 'OMO_SIM_0001' }, context).dataCategory).toBe('test');
  });

  it('reproduces 49 orders with 7 tests, 42 unverified and no double counting', async () => {
    const { repository } = snapshotRepository();
    const result = await repository.listOrders({ dataCategory: 'all', page: 1, pageSize: 100 });
    expect(result).toMatchObject({ total: 49, categoryTotals: { business: 0, test: 7, acceptance: 0, unverified: 42 } });
    expect(Object.values(result.categoryTotals!).reduce((a, b) => a + b, 0)).toBe(result.total);
    for (const row of result.items) expect(await repository.findOrder(row.id, 'all', 'all')).toMatchObject({ dataCategory: row.dataCategory, categoryReason: row.categoryReason });
    const financial = await repository.listSettlements({ dataCategory: 'all', page: 1, pageSize: 100 });
    expect(financial).toMatchObject({ total: 6, categoryAmounts: { business: 0, test: 6600, acceptance: 0, unverified: 0 } });
    const health = { health: async () => ({ level: 'healthy', incidents: [] }) };
    const overview = await new OverviewService(repository, health as any).summary('all', 'all', 'all');
    expect(overview.vehicles.total).toBe(0);
    expect(overview.finance.effectiveAmountCentsToday).toBe(0);
    expect(overview.dataBreakdown?.orders).toEqual(result.categoryTotals);
  });

  it('summarizes the scoped keyword and state result before category filtering and pagination', async () => {
    const { repository } = snapshotRepository();
    const page1 = await repository.listOrders({ scenicAreaId: 'tianmashan', status: 'cancelled', dataCategory: 'unverified', page: 1, pageSize: 10 });
    const page2 = await repository.listOrders({ scenicAreaId: 'tianmashan', status: 'cancelled', dataCategory: 'unverified', page: 2, pageSize: 10 });
    expect(page1.total).toBe(42);
    expect(page1.categoryTotals).toEqual({ business: 0, test: 1, acceptance: 0, unverified: 42 });
    expect(page2.categoryTotals).toEqual(page1.categoryTotals);
    expect(new Set([...page1.items, ...page2.items].map(row => row.id)).size).toBe(20);
    const search = await repository.listOrders({ keyword: 'ORDER-48', dataCategory: 'test', page: 1, pageSize: 10 });
    expect(search).toMatchObject({ total: 0, categoryTotals: { test: 0, unverified: 1 } });
  });

  it('ignores synthetic demo flags introduced by normalization and inherits raw test identity', async () => {
    const { repository, rows } = snapshotRepository();
    rows.trip_settlements.push({ _id: 'unknown', orderId: 'trip-48', originalAmountCents: 100 });
    expect(await repository.findSettlement('unknown', 'all', 'all')).toMatchObject({ isDemo: true, dataCategory: 'unverified' });
    expect(await repository.findOrder('trip-48', 'all', 'all')).toMatchObject({ dataCategory: 'unverified' });
    rows.vehicles.push({ _id: 'sim-db-id', ugvID: 'OTHER-SIM', scenicAreaId: 'tianmashan', isTest: true });
    rows.trips.push({ _id: 'raw-test', vehicleId: 'sim-db-id', scenicAreaId: 'tianmashan' });
    rows.trip_settlements.push({ _id: 'inherited', orderId: 'raw-test', originalAmountCents: 10 });
    expect(await repository.findSettlement('inherited', 'all', 'all')).toMatchObject({ dataCategory: 'test' });
    rows.financial_adjustments.push({ id: 'a', settlementId: 'inherited', amountCents: -5 });
    const page = await repository.listSettlements({ dataCategory: 'test', page: 1, pageSize: 1 });
    expect(page.categoryAmounts?.test).toBe(6605);
    expect(page.categoryTotals?.unverified).toBe(1);
  });

  it('returns a simulated ride fare by order number without counting it as cash', async () => {
    const { repository, rows } = snapshotRepository();
    rows.trip_settlements.push({
      _id: 'sim-settlement', orderId: 'trip-0', orderNo: 'SCAN-RIDE-01', scenicAreaId: 'tianmashan',
      paymentProvider: 'demo', simulation: true, actualPaidFen: 0, paymentStatus: 'demo_paid',
      originalAmountCents: 2900, fee: { timeFee: { amount: 6 }, distanceFee: { amount: 15 }, parkingFee: { amount: 8 } },
    });
    const query = { keyword: 'SCAN-RIDE-01', page: 1, pageSize: 10 };
    const list = await repository.listSettlements({ ...query, dataCategory: 'test' });
    expect(list.total).toBe(1);
    const detail = await repository.findSettlement(list.items[0].id, 'all', 'test');
    expect(detail).toMatchObject({
      orderNo: 'SCAN-RIDE-01', effectiveAmountCents: 2900, simulationPaidCents: 0,
      fare: { timeCents: 600, distanceCents: 1500, parkingCents: 800 },
    });
    expect((await repository.listSettlements({ ...query, dataCategory: 'business' })).total).toBe(0);
    expect(await repository.paymentCash('all', 'all')).toMatchObject({ receivedFen: 0, paymentCount: 0 });
  });

  it('keeps missing fee components and legacy simulated receipts unknown', async () => {
    const { repository, rows } = snapshotRepository();
    rows.trip_settlements[0].fee = { timeFee: { amount: 0 }, distanceFee: { amount: -1 } };
    const row = await repository.findSettlement('settlement-0', 'all', 'all');
    expect(row?.fare).toEqual({ timeCents: 0, distanceCents: null, parkingCents: null });
    expect(row?.simulationPaidCents).toBeUndefined();
    expect((await repository.findSettlement('settlement-1', 'all', 'all'))?.fare).toBeUndefined();
  });

  it('filters cash with its refunds and keeps acceptance separate from unreconciled business evidence', async () => {
    const { repository, rows } = snapshotRepository();
    rows.payment_orders = [
      { _id: 'acceptance-payment', provider: 'wechat', kind: 'payment_acceptance', status: 'success', scenicAreaId: 'tianmashan', amountFen: 20000, transactionId: 'wx-a' },
      { _id: 'rental-payment', provider: 'wechat', tripId: 'trip-48', status: 'success', scenicAreaId: 'tianmashan', amountFen: 100, transactionId: 'wx-r' },
    ];
    rows.payment_refunds = [
      { _id: 'refund-a', paymentId: 'acceptance-payment', status: 'success', scenicAreaId: 'tianmashan', amountFen: 20000, outRefundNo: 'refund-a', refundId: 'wx-refund-a' },
      { _id: 'refund-r', paymentId: 'rental-payment', status: 'processing', scenicAreaId: 'tianmashan', amountFen: 100, outRefundNo: 'refund-r' },
    ];
    const all = await repository.paymentCash('all', 'all');
    expect(all).toMatchObject({ receivedFen: 20100, refundedFen: 20000, acceptanceReceivedFen: 20000, reconciliationStatus: 'wechat_bill_not_verified' });
    const acceptance = await repository.paymentCash('all', 'acceptance');
    expect(acceptance).toMatchObject({ receivedFen: 20000, refundedFen: 20000, issueCount: 0 });
    expect(acceptance.records).toHaveLength(1);
    expect(acceptance.records[0]).toMatchObject({ dataCategory: 'acceptance' });
    const unverified = await repository.paymentCash('all', 'unverified');
    expect(unverified).toMatchObject({ receivedFen: 100, refundedFen: 0, pendingRefundFen: 100, issueCount: 0 });
  });

  it('preserves SDK geometry serialization and marks the seeded five-point route pending', async () => {
    const { repository, rows } = snapshotRepository();
    const geometry = rows.scenic_areas[0].routeGeoJson.features[0].geometry;
    rows.scenic_areas[0].routeGeoJson.features[0].geometry = { points: geometry.coordinates, toJSON: () => geometry };
    expect((await repository.listScenicAreas('all', 'business'))[0]).toMatchObject({ routeSource: 'preset', routeVerification: 'pending',
      routeGeoJson: { features: [{ geometry: { type: 'LineString', coordinates: geometry.coordinates } }] } });
  });

  it('does not seed empty CloudBase registries and propagates read failures', async () => {
    const { repository, rows, all } = snapshotRepository();
    for (const key of Object.keys(rows)) rows[key] = [];
    expect(await repository.listScenicAreas('all', 'all')).toEqual([]);
    expect(await repository.listOrders({ dataCategory: 'all', page: 1, pageSize: 10 })).toMatchObject({ items: [], total: 0 });
    all.mockRejectedValue(new Error('read failed'));
    await expect(repository.listOrders({ dataCategory: 'all', page: 1, pageSize: 10 })).rejects.toThrow('read failed');
  });
});

describe('report validity and communication', () => {
  it.each([[60_000, 'fresh'], [60_001, 'delayed'], [300_000, 'delayed'], [300_001, 'offline'], [-5000, 'fresh'], [-5001, 'unknown']])('ages %s ms as %s', (age, state) => {
    expect(vehicleQuality({ lastReportAt: new Date(now - Number(age)).toISOString() }, now).communication.state).toBe(state);
  });

  it('prefers valid report time, falls back to heartbeats and never uses ordinary update time', () => {
    expect(vehicleQuality({ lastReportAt: new Date(now - 600_000), heartbeatAt: new Date(now) }, now).communication.state).toBe('offline');
    expect(vehicleQuality({ lastReportAt: 'broken', heartbeatAt: new Date(now) }, now).communication.state).toBe('fresh');
    expect(vehicleQuality({ updatedAt: new Date(now), updateTime: now }, now).communication.state).toBe('unknown');
    expect(vehicleQuality({ lastReportAt: null, latestPayload: { header: { timestamp: now / 1000 } } }, now).communication.state).toBe('fresh');
  });

  it('retains business state and distinguishes unknown units, missing battery and missing location', async () => {
    const { repository } = snapshotRepository();
    expect((await repository.listVehicles('tianmashan', 'all', 'all'))[0]).toMatchObject({ status: 'available', dataCategory: 'unverified',
      communication: { state: 'offline' }, telemetryQuality: { speedKnown: false, batteryKnown: true, positionKnown: true } });
    expect(vehicleQuality({ latitude: 28, speed: 0, telemetrySpeedUnit: 'unknown' }, now).telemetryQuality).toEqual({ positionKnown: false, batteryKnown: false, speedKnown: false });
    expect(vehicleQuality({ speed: 2, telemetrySpeedUnit: 'mps' }, now).measuredSpeedKph).toBe(7.2);
  });

  it('keeps service health separate from stale fleet reports and describes probes accurately', async () => {
    const { repository } = snapshotRepository();
    vi.spyOn(repository, 'ping').mockResolvedValue({ ok: true, latencyMs: 1 });
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, json: async () => ({ cloudbase: { ready: true }, mqtt: { connected: true } }) } as Response);
    try {
      const result = await new SystemService(repository, new ConfigService({ MQTT_BRIDGE_HEALTH_URL: 'http://private/probe' })).health('all', 'all', 'all');
      expect(result).toMatchObject({ level: 'healthy', vehicleCommunication: { offline: 1, level: 'critical' } });
      expect(result.components.find(row => row.key === 'cloudbase')?.message).toBe('读取检查通过');
      expect(result.incidents[0]).toMatchObject({ group: 'vehicle', occurredAt: result.checkedAt });
    } finally { fetchMock.mockRestore(); }
  });
});


it('keeps unknown historical order states out of cancelled counts', () => {
  expect(normalizeOrderStatus('not_a_known_status')).toBe('unknown');
  expect(normalizeOrderStatus(undefined)).toBe('unknown');
  expect(normalizeOrderStatus('ongoing')).toBe('active');
});
