import { Inject, Injectable } from '@nestjs/common';
import { RepositoryService } from '../database/repository.service';
import type { DataCategoryFilter, DataScope, OverviewSummary, VehicleStatus } from '../domain/models';
import { categoryTotals, categoryAmounts, matchesCategory, communicationState } from '../domain/data-quality';
import { SystemService } from './system.service';

export const shanghaiDate = (value: string | number | Date) => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date(value));

@Injectable()
export class OverviewService {
  constructor(
    @Inject(RepositoryService) private readonly repository: RepositoryService,
    @Inject(SystemService) private readonly system: SystemService,
  ) {}

  async summary(scenicAreaId: string, dataScope: DataScope = 'all', dataCategory?: DataCategoryFilter): Promise<OverviewSummary> {
    const scenicIds = scenicAreaId === 'all'
      ? (await this.repository.listScenicAreas(dataScope, dataCategory)).map((item) => item.id)
      : [scenicAreaId];
    const [vehicleLists, orderPage, settlementPage, health] = await Promise.all([
      Promise.all(scenicIds.map((id) => this.repository.listVehicles(id, dataScope, dataCategory ? 'all' : undefined))),
      this.repository.listOrders({ scenicAreaId, dataScope, dataCategory: dataCategory ? 'all' : undefined, page: 1, pageSize: 10_000 }),
      this.repository.listSettlements({ scenicAreaId, dataScope, dataCategory: dataCategory ? 'all' : undefined, page: 1, pageSize: 10_000 }),
      dataCategory ? this.system.health(scenicAreaId, dataScope, dataCategory) : this.system.health(scenicAreaId, dataScope),
    ]);
    const allVehicles = vehicleLists.flat();
    const allOrders = orderPage.items;
    const allSettlements = settlementPage.items;
    const vehicles = dataCategory ? allVehicles.filter(item => item.dataCategory === 'business') : allVehicles;
    const orders = dataCategory ? allOrders.filter(item => item.dataCategory === 'business') : allOrders;
    const settlements = dataCategory ? allSettlements.filter(item => item.dataCategory === 'business') : allSettlements;
    const today = shanghaiDate(Date.now());
    const countVehicles = (status: VehicleStatus) => vehicles.filter((item) => item.status === status).length;
    const terminalToday = (status: 'completed' | 'cancelled') => orders.filter((item) => (
      item.status === status && shanghaiDate(item.endAt || item.createdAt) === today
    )).length;
    const todaySettlements = settlements.filter((item) => shanghaiDate(item.settledAt) === today);

    return {
      ...(dataCategory ? {
        dataBreakdown: { vehicles: categoryTotals(allVehicles), orders: categoryTotals(allOrders),
          settlements: categoryTotals(allSettlements), settlementAmounts: categoryAmounts(allSettlements) },
        communication: {
          fresh: allVehicles.filter(item => communicationState(item.communication?.reportedAt || null) === 'fresh').length,
          delayed: allVehicles.filter(item => communicationState(item.communication?.reportedAt || null) === 'delayed').length,
          offline: allVehicles.filter(item => communicationState(item.communication?.reportedAt || null) === 'offline').length,
          unknown: allVehicles.filter(item => communicationState(item.communication?.reportedAt || null) === 'unknown').length,
        },
      } : {}),
      updatedAt: new Date().toISOString(),
      scenicAreaId,
      vehicles: {
        total: vehicles.length,
        available: countVehicles('available'),
        active: countVehicles('active'),
        charging: countVehicles('charging'),
        offline: countVehicles('offline'),
        fault: countVehicles('fault'),
      },
      orders: {
        waitingPickup: orders.filter((item) => item.status === 'waiting_pickup').length,
        active: orders.filter((item) => item.status === 'active').length,
        completedToday: terminalToday('completed'),
        cancelledToday: terminalToday('cancelled'),
      },
      finance: {
        settlementCountToday: todaySettlements.length,
        effectiveAmountCentsToday: todaySettlements.reduce((sum, item) => sum + item.effectiveAmountCents, 0),
      },
      health: { level: health.level, incidentCount: dataCategory ? health.incidents.filter(item => item.group === 'service').length : health.incidents.length },
      recentOrders: allOrders.filter(item => matchesCategory(item, dataCategory)).slice(0, 5),
      activeVehicles: vehicles.filter((item) => item.status === 'active').slice(0, 4),
    };
  }
}
