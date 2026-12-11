import type { AdminApi } from './contract';
import { queryString, request, setCsrfToken } from './client';
import type { CashOrderRecord, FinanceSummary, HistoricalOrder, Order, OverviewSummary, PageResult, ScenicArea, SessionInfo, Settlement, SystemHealth, Vehicle, VehicleCommand } from '@/types/domain';

const dataScope = 'all';
const dataCategory = 'all';

export const realApi: AdminApi = {
  async login(input) { const data = await request<SessionInfo>('/auth/login', { method: 'POST', body: JSON.stringify(input) }); setCsrfToken(data.csrfToken); return data; },
  async logout() { await request<void>('/auth/logout', { method: 'POST' }); setCsrfToken(''); },
  async me() { const data = await request<SessionInfo>('/auth/me'); setCsrfToken(data.csrfToken); return data; },
  async changePassword(input) { await request<void>('/auth/password', { method: 'POST', body: JSON.stringify(input) }); },
  overview: (scenicAreaId, category = 'all') => request<OverviewSummary>(`/overview${queryString({ scenicAreaId, dataScope, dataCategory: category })}`),
  scenicAreas: () => request<ScenicArea[]>(`/scenic-areas${queryString({ dataScope, dataCategory })}`),
  mapVehicles: (scenicAreaId) => request<Vehicle[]>(`/map/vehicles${queryString({ scenicAreaId, dataScope, dataCategory })}`),
  orders: (query) => request<PageResult<Order>>(`/orders${queryString({ dataScope, dataCategory, ...query })}`),
  order: (id) => request<Order>(`/orders/${encodeURIComponent(id)}${queryString({ dataScope, dataCategory })}`),
  historicalOrders: (query) => request<PageResult<HistoricalOrder>>(`/historical-orders${queryString(query)}`),
  historicalOrder: (id) => request<HistoricalOrder>(`/historical-orders/${encodeURIComponent(id)}`),
  addOrderNote: (id, content) => request<Order>(`/orders/${encodeURIComponent(id)}/notes`, { method: 'POST', body: JSON.stringify({ content }) }),
  deleteOrderNote: (id, noteId) => request<Order>(`/orders/${encodeURIComponent(id)}/notes/${encodeURIComponent(noteId)}`, { method: 'DELETE' }),
  financeSummary: (scenicAreaId, category = 'all') => request<FinanceSummary>(`/finance/summary${queryString({ scenicAreaId, dataScope, dataCategory: category })}`),
  acceptanceCashOrder: (outTradeNo, scenicAreaId) => request<CashOrderRecord>(`/finance/acceptance-orders/${encodeURIComponent(outTradeNo)}${queryString({ scenicAreaId })}`),
  settlements: (query) => request<PageResult<Settlement>>(`/finance/settlements${queryString({ dataScope, dataCategory, ...query })}`),
  settlement: (id) => request<Settlement>(`/finance/settlements/${encodeURIComponent(id)}${queryString({ dataScope, dataCategory })}`),
  adjustSettlement: (id, input) => request<Settlement>(`/finance/settlements/${encodeURIComponent(id)}/adjustments`, { method: 'POST', body: JSON.stringify(input) }),
  reverseAdjustment: (settlementId, adjustmentId, reason, idempotencyKey) => request<Settlement>(`/finance/settlements/${encodeURIComponent(settlementId)}/adjustments/${encodeURIComponent(adjustmentId)}/reverse`, { method: 'POST', body: JSON.stringify({ reason, idempotencyKey }) }),
  systemHealth: (scenicAreaId, category = 'all') => request<SystemHealth>(`/system/health${queryString({ scenicAreaId, dataScope, dataCategory: category })}`),
  sendVehicleCommand: (input) => request<VehicleCommand>('/vehicle-commands', { method: 'POST', body: JSON.stringify(input) }),
  vehicleCommands: (scenicAreaId) => request<VehicleCommand[]>(`/vehicle-commands${queryString({ scenicAreaId, dataScope })}`),
};
