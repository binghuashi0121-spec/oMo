import type { DataCategoryFilter, CategoryTotals, CategorizedRecord, VehicleCommunication } from './models';
import { resolveVehicleCoordinates } from './rules';

type SourceRecord = Record<string, any>;
export interface SourceContext {
  testScenicIds: Set<string>;
  testVehicleIds: Set<string>;
  memoryFixture?: boolean;
}

const simulatorIds = new Set(['OMO_SIM_0001', 'OMO_STAGING_0001']);

export function classifyRecord(record: SourceRecord, context: SourceContext, linkedEvidence?: Required<CategorizedRecord>): Required<CategorizedRecord> {
  if (context.memoryFixture) return { dataCategory: 'test', categoryReason: '隔离环境预置数据' };
  if (record.isDemo === true || record.isTest === true || record.paymentProvider === 'demo' || record.provider === 'demo'
    || String(record.paymentStatus || record.payStatus || '').startsWith('demo_')) {
    return { dataCategory: 'test', categoryReason: '记录带有测试或演示标记' };
  }
  if (context.testScenicIds.has(String(record.scenicAreaId || ''))) {
    return { dataCategory: 'test', categoryReason: '关联测试景区' };
  }
  const identities = [record._id, record.id, record.ugvID, record.vehicleId, record.vehicleNo].filter(Boolean).map(String);
  if (identities.some(id => simulatorIds.has(id) || context.testVehicleIds.has(id))) {
    return { dataCategory: 'test', categoryReason: '关联项目专用模拟或测试车辆' };
  }
  if (record.kind === 'payment_acceptance') return { dataCategory: 'acceptance', categoryReason: '明确标记为资金验收用途' };
  if (linkedEvidence && ['test', 'acceptance'].includes(linkedEvidence.dataCategory)) return linkedEvidence;
  return { dataCategory: 'unverified', categoryReason: '尚缺业务来源核实证据' };
}

export function categoryTotals(records: CategorizedRecord[]): CategoryTotals {
  const totals: CategoryTotals = { business: 0, test: 0, acceptance: 0, unverified: 0 };
  for (const record of records) totals[record.dataCategory || 'unverified']++;
  return totals;
}

export function categoryAmounts(records: Array<CategorizedRecord & { effectiveAmountCents: number }>): CategoryTotals {
  const amounts: CategoryTotals = { business: 0, test: 0, acceptance: 0, unverified: 0 };
  for (const record of records) amounts[record.dataCategory || 'unverified'] += record.effectiveAmountCents;
  return amounts;
}

export function matchesCategory(record: CategorizedRecord, category?: DataCategoryFilter): boolean {
  return !category || category === 'all' || record.dataCategory === category;
}

function numberValue(value: unknown): number | null {
  if (value === undefined || value === null || value === '' || typeof value === 'boolean') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function reportTime(value: unknown, now: number): number | null {
  if (value === undefined || value === null || value === '' || typeof value === 'boolean') return null;
  let timestamp: number;
  if (value instanceof Date) timestamp = value.getTime();
  else if (typeof value === 'number' || /^\d{10,13}$/.test(String(value))) {
    const numeric = Number(value);
    timestamp = numeric < 1_000_000_000_000 ? numeric * 1000 : numeric;
  } else if (typeof value === 'object') {
    const document = value as Record<string, any>;
    timestamp = document.$date ? new Date(document.$date).getTime() : Number(document._seconds) * 1000;
  } else timestamp = Date.parse(String(value));
  return Number.isFinite(timestamp) && timestamp > 0 && timestamp <= now + 5000 ? timestamp : null;
}

export function communicationState(reportedAt: string | null, now = Date.now()): VehicleCommunication['state'] {
  const timestamp = reportedAt ? reportTime(reportedAt, now) : null;
  if (timestamp === null) return 'unknown';
  const age = Math.max(0, now - timestamp);
  if (age > 300_000) return 'offline';
  if (age > 60_000) return 'delayed';
  return 'fresh';
}

export function vehicleQuality(record: SourceRecord, now = Date.now()) {
  const latest = record.latestPayload?.payload || record.statusInfo || record.payload || {};
  const timestamp = [record.lastReportAt, record.heartbeatAt, record.lastMessageAt, record.latestPayload?.header?.timestamp]
    .map(value => reportTime(value, now)).find(value => value !== null) ?? null;
  const reportedAt = timestamp === null ? null : new Date(timestamp).toISOString();
  const battery = numberValue(record.batteryPercent ?? record.electiricQuantity ?? record.battery ?? latest.electiricQuantity ?? latest.battery);
  const unit = record.telemetrySpeedUnit || latest.telemetrySpeedUnit;
  const explicitSpeed = numberValue(record.speedKph);
  const rawSpeed = numberValue(record.speed ?? latest.speed);
  const speed = unit === 'unknown' ? null : explicitSpeed ?? (unit === 'mps' && rawSpeed !== null ? rawSpeed * 3.6 : unit === 'kph' ? rawSpeed : null);
  const coordinates = resolveVehicleCoordinates(record);
  const point = coordinates.positionGcj02;
  const coordinatePairs = [record.positionGcj02, record.positionWgs84,
    { latitude: record.rawLatitude, longitude: record.rawLongitude },
    { latitude: record.latitude ?? record.lat ?? latest.latitude ?? latest.lat, longitude: record.longitude ?? record.lng ?? latest.longitude ?? latest.lng }];
  const hasCoordinatePair = coordinatePairs.some(pair => pair && numberValue(pair.latitude) !== null && numberValue(pair.longitude) !== null);
  const positionKnown = hasCoordinatePair && Number.isFinite(point.latitude) && Number.isFinite(point.longitude)
    && Math.abs(point.latitude) <= 90 && Math.abs(point.longitude) <= 180 && !(point.latitude === 0 && point.longitude === 0);
  return {
    communication: {
      state: communicationState(reportedAt, now), reportedAt,
      checkedAt: new Date(now).toISOString(), ageMs: timestamp === null ? null : Math.max(0, now - timestamp),
    } as VehicleCommunication,
    telemetryQuality: {
      batteryKnown: battery !== null && battery >= 0 && battery <= 100,
      speedKnown: speed !== null && speed >= 0,
      positionKnown,
    },
    measuredSpeedKph: speed,
  };
}
