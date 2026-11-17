import { ConfigService } from '@nestjs/config';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RepositoryService } from '../src/database/repository.service';

function fixture() {
  const rows: Record<string, any[]> = {
    scenic_areas: [{ _id: 'test-site', name: '测试场地', isDemo: true }],
    vehicles: [],
    trips: [{ _id: 'trip-a', orderNo: 'A', scenicAreaId: 'test-site', status: 'active', runtimeId: 'runtime-a', openid: 'owner-a', startTime: '2026-11-11T12:49:39.577Z', createdAt: '2026-11-11T12:47:30.000Z', distance: 0, durationMinutes: 0 }],
    trip_runtime: [{ _id: 'runtime-a', tripId: 'trip-a', scenicAreaId: 'test-site', openid: 'owner-a', distanceMetersRaw: 40.506, isTempParking: true, parkingSessions: [{ startAt: '2026-11-11T12:52:05.000Z', endAt: null }] }],
  };
  const repository = new RepositoryService(new ConfigService({ DATA_DRIVER: 'memory' }));
  vi.spyOn(repository, 'isCloudbase').mockReturnValue(true);
  vi.spyOn(repository as any, 'all').mockImplementation(async (name: any) => structuredClone(rows[name] || []));
  const find = vi.spyOn(repository as any, 'findDoc').mockImplementation(async (name: any, id: any) => structuredClone(rows[name]?.find(row => row._id === id) || null));
  return { repository, rows, find };
}
const query = { scenicAreaId: 'test-site', dataCategory: 'all' as const, page: 1, pageSize: 10 };
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('ongoing order runtime projection', () => {
  it('shows matching runtime meters and elapsed minutes in both list and detail without writes', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-11T12:53:05.000Z'));
    const { repository, rows } = fixture(); const before = structuredClone(rows);
    const list = await repository.listOrders(query);
    const detail = await repository.findOrder('trip-a', 'all', 'all');
    expect(list.items[0]).toMatchObject({ distanceKm: 0.04, durationMinutes: 3, dataCategory: 'test' });
    expect(detail).toMatchObject({ distanceKm: 0.04, durationMinutes: 3 });
    expect(detail?.tripProgress).toMatchObject({ isTempParking: true, parkingSeconds: 60, distanceMeters: 40.506 });
    expect(list.categoryTotals).toEqual({ business: 0, test: 1, acceptance: 0, unverified: 0 });
    expect(rows).toEqual(before);
    rows.trip_runtime[0].distanceMetersRaw = 61;
    expect((await repository.listOrders(query)).items[0].distanceKm).toBe(0.06);
  });
  it.each(['completed', 'cancelled', 'waiting_pickup'])('preserves %s stored metrics', async status => {
    const { repository, rows, find } = fixture();
    Object.assign(rows.trips[0], { status, distance: 1.23, durationMinutes: 17 });
    expect((await repository.listOrders(query)).items[0]).toMatchObject({ distanceKm: 1.23, durationMinutes: 17 });
    expect(find).not.toHaveBeenCalled();
  });
  it.each([{ tripId: 'other' }, { scenicAreaId: 'other' }, { openid: 'other' }])('rejects unrelated runtime %j', async mismatch => {
    const { repository, rows } = fixture(); Object.assign(rows.trip_runtime[0], mismatch);
    expect((await repository.findOrder('trip-a', 'all', 'all'))?.distanceKm).toBe(0);
  });
  it.each([null, '', -1, 'bad', Infinity])('ignores invalid runtime distance %s', async value => {
    const { repository, rows } = fixture(); rows.trips[0].distance = 0.12; rows.trip_runtime[0].distanceMetersRaw = value;
    expect((await repository.findOrder('trip-a', 'all', 'all'))?.distanceKm).toBe(0.12);
  });
  it('allows a missing runtime but surfaces a database read failure', async () => {
    const { repository, rows, find } = fixture(); rows.trip_runtime = [];
    expect((await repository.listOrders(query)).items[0].distanceKm).toBe(0);
    find.mockRejectedValue(new Error('runtime read unavailable'));
    await expect(repository.listOrders(query)).rejects.toThrow('runtime read unavailable');
  });
  it('projects parking onto the owning vehicle and removes it after recovery/completion', async () => {
    const { repository, rows } = fixture();
    rows.trips[0].ugvID = 'SIM';
    rows.vehicles = [{ _id: 'vehicle', ugvID: 'SIM', scenicAreaId: 'test-site', activeOrderId: 'trip-a', status: 'active' }];
    expect((await repository.listVehicles('test-site', 'all', 'all'))[0].tripProgress?.isTempParking).toBe(true);
    rows.trip_runtime[0].isTempParking = false;
    rows.trip_runtime[0].parkingSessions[0].endAt = '2026-11-11T12:53:05.000Z';
    expect((await repository.listVehicles('test-site', 'all', 'all'))[0].tripProgress).toMatchObject({ isTempParking: false, parkingSeconds: 60 });
    rows.trips[0].status = 'completed';
    expect((await repository.listVehicles('test-site', 'all', 'all'))[0].tripProgress).toBeUndefined();
    rows.trips[0].status = 'active'; rows.trips[0].ugvID = 'different';
    expect((await repository.listVehicles('test-site', 'all', 'all'))[0].tripProgress).toBeUndefined();
  });
});
