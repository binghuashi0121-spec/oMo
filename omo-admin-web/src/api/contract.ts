import type {
  CashOrderRecord,
  DataCategoryFilter,
  FinanceSummary,
  HistoricalOrder,
  HistoricalOrderQuery,
  Order,
  OrderQuery,
  OverviewSummary,
  PageResult,
  ScenicArea,
  SessionInfo,
  Settlement,
  SettlementQuery,
  SystemHealth,
  Vehicle,
  VehicleCommand,
} from '@/types/domain';

export interface AdminApi {
  login(input: { username: string; password: string }): Promise<SessionInfo>;
  logout(): Promise<void>;
  me(): Promise<SessionInfo>;
  changePassword(input: { currentPassword: string; newPassword: string }): Promise<void>;
  overview(scenicAreaId?: string, dataCategory?: DataCategoryFilter): Promise<OverviewSummary>;
  scenicAreas(): Promise<ScenicArea[]>;
  mapVehicles(scenicAreaId: string): Promise<Vehicle[]>;
  orders(query: OrderQuery): Promise<PageResult<Order>>;
  order(id: string): Promise<Order>;
  historicalOrders(query: HistoricalOrderQuery): Promise<PageResult<HistoricalOrder>>;
  historicalOrder(id: string): Promise<HistoricalOrder>;
  addOrderNote(id: string, content: string): Promise<Order>;
  deleteOrderNote(id: string, noteId: string): Promise<Order>;
  financeSummary(scenicAreaId?: string, dataCategory?: DataCategoryFilter): Promise<FinanceSummary>;
  acceptanceCashOrder(outTradeNo: string, scenicAreaId?: string): Promise<CashOrderRecord>;
  settlements(query: SettlementQuery): Promise<PageResult<Settlement>>;
  settlement(id: string): Promise<Settlement>;
  adjustSettlement(id: string, input: { type: 'charge' | 'credit'; amountCents: number; reason: string; idempotencyKey: string }): Promise<Settlement>;
  reverseAdjustment(settlementId: string, adjustmentId: string, reason: string, idempotencyKey: string): Promise<Settlement>;
  systemHealth(scenicAreaId?: string, dataCategory?: DataCategoryFilter): Promise<SystemHealth>;
  setMockHealthScenario?(level: 'healthy' | 'degraded' | 'critical'): Promise<SystemHealth>;
  sendVehicleCommand(input: {
    scenicAreaId: string;
    vehicleId: string;
    commandKey: string;
    params: Record<string, unknown>;
    reason: string;
    idempotencyKey: string;
  }): Promise<VehicleCommand>;
  vehicleCommands(scenicAreaId?: string): Promise<VehicleCommand[]>;
}
