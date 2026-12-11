export interface TripProgress { isTempParking: boolean | null; parkingStartedAt: string | null; parkingSeconds: number; distanceMeters: number | null; checkedAt: string; reportedAt: string | null }
import type { FeatureCollection } from 'geojson';

export type DataCategory = 'business' | 'test' | 'acceptance' | 'unverified';
export type DataCategoryFilter = DataCategory | 'all';
export type CategoryTotals = Record<DataCategory, number>;
export interface CategorizedRecord { dataCategory?: DataCategory; categoryReason?: string }
export interface VehicleCommunication { state: 'fresh' | 'delayed' | 'offline' | 'unknown'; reportedAt: string | null; checkedAt: string; ageMs: number | null }
export type HealthLevel = 'healthy' | 'degraded' | 'critical';
export type VehicleStatus = 'available' | 'active' | 'charging' | 'offline' | 'fault';
export type OrderStatus = 'waiting_pickup' | 'active' | 'completed' | 'cancelled' | 'unknown';
export type CommandStatus = 'pending' | 'sent' | 'acked' | 'failed' | 'timed_out';

export interface Coordinate {
  latitude: number;
  longitude: number;
}

export interface ScenicArea extends CategorizedRecord {
  routeSource?: 'preset' | 'unverified';
  routeVerification?: 'pending';
  id: string;
  name: string;
  shortName: string;
  status: 'active' | 'maintenance';
  centerGcj02: Coordinate;
  zoom: number;
  routeGeoJson: FeatureCollection;
  isDemo?: boolean;
}

export interface Vehicle extends CategorizedRecord { tripProgress?: TripProgress;
  communication?: VehicleCommunication;
  telemetryQuality?: { batteryKnown: boolean; speedKnown: boolean; positionKnown: boolean };
  id: string;
  scenicAreaId: string;
  vehicleNo: string;
  status: VehicleStatus;
  batteryPercent: number;
  heartbeatAt: string;
  positionWgs84: Coordinate;
  positionGcj02: Coordinate;
  activeOrderId?: string;
  speedKph: number;
  isDemo?: boolean;
}

export interface OrderNote {
  id: string;
  orderId: string;
  content: string;
  createdAt: string;
  createdBy: string;
}

export interface Order extends CategorizedRecord { tripProgress?: TripProgress;
  id: string;
  scenicAreaId: string;
  orderNo: string;
  userMasked: string;
  vehicleId: string;
  vehicleNo: string;
  status: OrderStatus;
  startAt?: string;
  endAt?: string;
  createdAt: string;
  distanceKm: number;
  durationMinutes: number;
  originalAmountCents: number;
  effectiveAmountCents: number;
  noteCount: number;
  notes?: OrderNote[];
  isDemo?: boolean;
}

export interface HistoricalOrder {
  id: string;
  orderNo: string;
  scenicAreaId: string;
  scenicAreaName?: string;
  vehicleNo?: string;
  status: string;
  startAt?: string;
  endAt?: string;
  paymentStatus?: string;
  refundStatus?: string;
  paidAmountCents?: number;
  refundedAmountCents?: number;
  currency?: string;
}

export interface FinancialAdjustment {
  id: string;
  settlementId: string;
  scenicAreaId: string;
  amountCents: number;
  type: 'charge' | 'credit' | 'reversal';
  reason: string;
  reversedAdjustmentId?: string;
  idempotencyKey: string;
  createdAt: string;
  createdBy: string;
}

export interface Settlement extends CategorizedRecord {
  fare?: { timeCents: number | null; distanceCents: number | null; parkingCents: number | null };
  simulationPaidCents?: number;
  id: string;
  scenicAreaId: string;
  orderId: string;
  orderNo: string;
  originalAmountCents: number;
  adjustmentAmountCents: number;
  effectiveAmountCents: number;
  paymentStatus: 'demo_paid' | 'demo_pending' | 'demo_refunded' | 'paid' | 'pending_payment';
  paymentProvider?: 'wechat' | 'demo';
  paymentId?: string;
  transactionId?: string;
  refundStatus?: string;
  settledAt: string;
  adjustments?: FinancialAdjustment[];
  isDemo?: boolean;
}

export interface NotificationReceipt { id: string; at: string }

export interface CashOrderRecord extends CategorizedRecord {
  paymentId: string;
  kind?: string;
  campaignId?: string;
  receiptConfirmedAt?: string | null;
  tripId: string;
  outTradeNo: string;
  transactionId: string;
  amountFen: number;
  status: string;
  refundStatus: string;
  devicePurpose?: 'cancel' | 'pay';
  payerAmountFen: number | null;
  refundedFen: number;
  paymentNotification: NotificationReceipt | null;
  refunds: Array<{
    refundNo: string;
    wechatRefundId: string;
    amountFen: number;
    status: string;
    refundNotification: NotificationReceipt | null;
  }>;
}

export interface FinanceSummary {
  categoryTotals?: CategoryTotals;
  categoryAmounts?: CategoryTotals;
  billConfirmedAmountCents?: number | null;
  cash?: {
    acceptanceReceivedFen?: number; acceptanceRefundedFen?: number; acceptancePaymentCount?: number; rentalReceivedFen?: number; receivedFen: number; refundedFen: number; pendingRefundFen: number; netReceivedFen: number; issueCount: number; paymentCount: number;
    reconciliationStatus: string; truncated: boolean;
    records: CashOrderRecord[];
  };
  originalAmountCents: number;
  adjustmentAmountCents: number;
  effectiveAmountCents: number;
  settlementCount: number;
  trend: Array<{ date: string; amountCents: number }>;
}

export interface HealthComponent {
  key: string;
  name: string;
  level: HealthLevel;
  message: string;
  checkedAt: string;
  latencyMs?: number;
}

export interface SystemHealth {
  vehicleCommunication?: { total: number; fresh: number; delayed: number; offline: number; unknown: number; level: HealthLevel; message: string };
  level: HealthLevel;
  summary: string;
  checkedAt: string;
  dataFreshnessAt: string;
  components: HealthComponent[];
  incidents: Array<{ group?: 'service' | 'vehicle'; id: string; title: string; level: HealthLevel; occurredAt: string; detail: string }>;
}

export interface VehicleCommand {
  id: string;
  scenicAreaId: string;
  vehicleId: string;
  commandKey: string;
  params: Record<string, unknown>;
  reason: string;
  idempotencyKey: string;
  status: CommandStatus;
  createdAt: string;
  updatedAt: string;
  simulated: true;
}

export interface AdminUser {
  id: string;
  username: string;
  displayName: string;
  role: 'super_admin';
  mustChangePassword: boolean;
}

export interface SessionInfo {
  user: AdminUser;
  csrfToken: string;
  expiresAt: string;
}

export interface PageResult<T> {
  categoryTotals?: CategoryTotals;
  categoryAmounts?: CategoryTotals;
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface OverviewSummary {
  dataBreakdown?: { vehicles: CategoryTotals; orders: CategoryTotals; settlements: CategoryTotals; settlementAmounts: CategoryTotals };
  communication?: { fresh: number; delayed: number; offline: number; unknown: number };
  updatedAt: string;
  scenicAreaId: string;
  vehicles: { total: number; available: number; active: number; charging: number; offline: number; fault: number };
  orders: { waitingPickup: number; active: number; completedToday: number; cancelledToday: number };
  finance: { settlementCountToday: number; effectiveAmountCentsToday: number };
  health: { level: HealthLevel; incidentCount: number };
  recentOrders: Order[];
  activeVehicles: Vehicle[];
}

export interface OrderQuery {
  dataCategory?: DataCategoryFilter;
  scenicAreaId?: string;
  keyword?: string;
  status?: string;
  page?: number;
  pageSize?: number;
}

export interface HistoricalOrderQuery {
  keyword?: string;
  scenicAreaId?: string;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}

export interface SettlementQuery {
  dataCategory?: DataCategoryFilter;
  scenicAreaId?: string;
  keyword?: string;
  page?: number;
  pageSize?: number;
}

export interface ApiEnvelope<T> {
  code: string;
  message: string;
  data: T;
  requestId: string;
}
