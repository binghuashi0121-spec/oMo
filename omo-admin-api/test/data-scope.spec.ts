import { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import { RepositoryService } from '../src/database/repository.service';
import { OverviewService } from '../src/business/overview.service';

function cloudRepository() {
  const now = new Date().toISOString();
  const rows: Record<string, any[]> = {
    scenic_areas: [
      { _id: 'park', name: '运营景区' },
      { _id: 'test-park', name: '测试景区', isDemo: true },
    ],
    vehicles: [
      { _id: 'car', scenicAreaId: 'park', status: 'available', heartbeatAt: now },
      { _id: 'test-car', scenicAreaId: 'park', status: 'active', isDemo: true },
      { _id: 'inherited-car', scenicAreaId: 'test-park', status: 'active' },
    ],
    trips: [
      { _id: 'trip', scenicAreaId: 'park', status: 'completed', createdAt: now, endAt: now, originalAmountCents: 1000 },
      { _id: 'test-trip', scenicAreaId: 'park', status: 'completed', createdAt: now, isDemo: true },
      { _id: 'inherited-trip', scenicAreaId: 'test-park', status: 'completed', createdAt: now },
      { _id: 'historic-trip', scenicAreaId: 'park', status: 'completed', createdAt: now },
    ],
    trip_settlements: [
      { _id: 'settlement', scenicAreaId: 'park', orderId: 'trip', originalAmountCents: 1000, paymentProvider: 'wechat', paymentStatus: 'paid', paymentId: 'payment', settledAt: now },
      { _id: 'demo-settlement', scenicAreaId: 'park', orderId: 'historic-trip', originalAmountCents: 5000, paymentStatus: 'demo_paid', settledAt: now },
      { _id: 'flagged-payment', scenicAreaId: 'park', originalAmountCents: 9000, paymentProvider: 'wechat', paymentStatus: 'paid', paymentId: 'test-payment', isDemo: true, settledAt: now },
      { _id: 'inherited-payment', scenicAreaId: 'test-park', originalAmountCents: 8000, paymentProvider: 'wechat', paymentStatus: 'paid', paymentId: 'inherited', settledAt: now },
    ],
    financial_adjustments: [
      { id: 'adjustment', settlementId: 'settlement', amountCents: -100, type: 'credit', createdAt: now },
    ],
  };
  const repository = new RepositoryService(new ConfigService({ DATA_DRIVER: 'memory' }));
  vi.spyOn(repository, 'isCloudbase').mockReturnValue(true);
  const all = vi.spyOn(repository as any, 'all').mockImplementation(async (...args: unknown[]) => structuredClone(rows[String(args[0])] || []));
  vi.spyOn(repository as any, 'findDoc').mockImplementation(async (...args: unknown[]) => structuredClone(rows[String(args[0])]?.find(row => row._id === args[1]) || null));
  return { repository, rows, all };
}

describe('live data scope', () => {
  it('preserves default reads and excludes demonstration vehicles and parent scenic areas', async () => {
    const { repository } = cloudRepository();
    expect(await repository.listScenicAreas()).toHaveLength(2);
    expect((await repository.listScenicAreas('live')).map(row => row.id)).toEqual(['park']);
    expect(await repository.listVehicles('park')).toHaveLength(2);
    expect((await repository.listVehicles('park', 'live')).map(row => row.id)).toEqual(['car']);
    await expect(repository.listVehicles('test-park', 'live')).rejects.toThrow('景区不存在或不可访问');
  });

  it('filters before pagination and excludes orders backed by demonstration settlements', async () => {
    const { repository } = cloudRepository();
    const result = await repository.listOrders({ scenicAreaId: 'all', dataScope: 'live', page: 1, pageSize: 1 });
    expect(result.total).toBe(1);
    expect(result.items[0]).toMatchObject({ id: 'trip', effectiveAmountCents: 900 });
    expect(await repository.findOrder('test-trip', 'live')).toBeNull();
    expect(await repository.findOrder('inherited-trip', 'live')).toBeNull();
    expect(await repository.findOrder('historic-trip', 'live')).toBeNull();
    expect(await repository.findOrder('trip', 'live')).toMatchObject({ id: 'trip', effectiveAmountCents: 900 });
    expect(await repository.findOrder('historic-trip')).not.toBeNull();
  });

  it('applies the same scope to settlements, adjustments and detail lookups', async () => {
    const { repository } = cloudRepository();
    const result = await repository.listSettlements({ scenicAreaId: 'all', dataScope: 'live', page: 1, pageSize: 1 });
    expect(result.total).toBe(1);
    expect(result.items[0]).toMatchObject({ id: 'settlement', originalAmountCents: 1000, effectiveAmountCents: 900 });
    expect(await repository.findSettlement('demo-settlement', 'live')).toBeNull();
    expect(await repository.findSettlement('flagged-payment', 'live')).toBeNull();
    expect(await repository.findSettlement('inherited-payment', 'live')).toBeNull();
  });

  it('computes overview totals from the same filtered records', async () => {
    const { repository } = cloudRepository();
    const system = { health: vi.fn(async () => ({ level: 'healthy', incidents: [] })) };
    const result = await new OverviewService(repository, system as any).summary('all', 'live');
    expect(result.vehicles).toMatchObject({ total: 1, available: 1, active: 0 });
    expect(result.orders.completedToday).toBe(1);
    expect(result.finance).toEqual({ settlementCountToday: 1, effectiveAmountCentsToday: 900 });
    expect(result.recentOrders.map(order => order.id)).toEqual(['trip']);
    expect(system.health).toHaveBeenCalledWith('all', 'live');
  });

  it('returns empty live data instead of seeded examples, while retaining legacy defaults', async () => {
    const memory = new RepositoryService(new ConfigService({ DATA_DRIVER: 'memory' }));
    expect(await memory.listScenicAreas()).not.toHaveLength(0);
    expect(await memory.listScenicAreas('live')).toEqual([]);
    expect(await memory.listOrders({ scenicAreaId: 'all', dataScope: 'live', page: 1, pageSize: 10 })).toMatchObject({ items: [], total: 0 });
    const { repository, rows } = cloudRepository();
    rows.scenic_areas = [];
    expect(await repository.listScenicAreas('live')).toEqual([]);
    expect(await repository.listScenicAreas()).not.toHaveLength(0);
  });

  it('propagates storage failures so they cannot appear as successful zero totals', async () => {
    const { repository, all } = cloudRepository();
    all.mockRejectedValue(new Error('storage unavailable'));
    await expect(repository.listScenicAreas('live')).rejects.toThrow('storage unavailable');
    await expect(repository.listSettlements({ dataScope: 'live', page: 1, pageSize: 10 })).rejects.toThrow('storage unavailable');
  });
});
