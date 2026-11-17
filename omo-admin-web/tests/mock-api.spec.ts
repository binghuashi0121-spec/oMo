import { describe, expect, it } from 'vitest';
import { mockApi } from '../src/api/mock';

describe('admin web mock contract', () => {
  it('places the demo fleet on the calibrated road with readable geographic separation', async () => {
    const areas = await mockApi.scenicAreas();
    const area = areas.find(item => item.id === 'tianmashan')!;
    const feature = area.routeGeoJson.features.find(item => item.geometry.type === 'LineString')!;
    const road = (feature.geometry as { coordinates: number[][] }).coordinates;
    const fleet = await mockApi.mapVehicles(area.id);
    const metres = (a: number[], b: number[]) => {
      const radians = Math.PI / 180;
      const dLat = (b[1]! - a[1]!) * radians, dLon = (b[0]! - a[0]!) * radians;
      const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1]! * radians) * Math.cos(b[1]! * radians) * Math.sin(dLon / 2) ** 2;
      return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
    };
    const positions = fleet.map(item => [item.positionGcj02.longitude, item.positionGcj02.latitude]);
    positions.forEach(position => expect(road).toContainEqual(position));
    positions.forEach((position, i) => positions.slice(i + 1).forEach(other => expect(metres(position, other)).toBeGreaterThan(55)));
    road.slice(1).forEach((point, i) => expect(metres(road[i]!, point)).toBeLessThan(40));
  });

  it('aggregates overview data in one read-only request', async () => {
    const result = await mockApi.overview('tianmashan');
    expect(result).toMatchObject({ scenicAreaId: 'tianmashan', vehicles: { total: 4, available: 1, active: 1, charging: 1, offline: 1, fault: 0 }, orders: { waitingPickup: 0, active: 1 } });
    expect(result.recentOrders.length).toBeLessThanOrEqual(5);
    expect(result.activeVehicles[0].activeOrderId).toBe('trip-24081201');
  });
  it('requires the demo administrator account and creates a session', async () => {
    await expect(mockApi.login({ username:'guest', password:'123456' })).rejects.toThrow();
    const session=await mockApi.login({username:'admin',password:'123456'}); expect(session.user.role).toBe('super_admin'); expect((await mockApi.me()).user.id).toBe(session.user.id);
  });
  it('isolates map and order data by scenic area', async () => {
    const scenics=await mockApi.scenicAreas(); expect(scenics).toHaveLength(2); const tianma=await mockApi.mapVehicles('tianmashan'); const lake=await mockApi.mapVehicles('lakeside-demo'); expect(tianma.every((item)=>item.scenicAreaId==='tianmashan')).toBe(true); expect(lake.every((item)=>item.scenicAreaId==='lakeside-demo')).toBe(true); const orders=await mockApi.orders({scenicAreaId:'lakeside-demo'}); expect(orders.items.every((item)=>item.scenicAreaId==='lakeside-demo')).toBe(true);
  });
  it('keeps original settlement immutable across adjustment and reversal', async () => {
    const before=await mockApi.settlement('settle-2'); const key=crypto.randomUUID(); const adjusted=await mockApi.adjustSettlement('settle-2',{type:'credit',amountCents:300,reason:'测试运营补偿',idempotencyKey:key}); const duplicate=await mockApi.adjustSettlement('settle-2',{type:'credit',amountCents:300,reason:'测试运营补偿',idempotencyKey:key}); expect(duplicate.adjustments).toHaveLength(1); await expect(mockApi.adjustSettlement('settle-2',{type:'credit',amountCents:301,reason:'测试运营补偿',idempotencyKey:key})).rejects.toThrow(/幂等键/); expect(adjusted.originalAmountCents).toBe(before.originalAmountCents); expect(adjusted.effectiveAmountCents).toBe(before.effectiveAmountCents-300); const row=adjusted.adjustments!.at(-1)!; const reversed=await mockApi.reverseAdjustment('settle-2',row.id,'测试撤销补偿',crypto.randomUUID()); expect(reversed.originalAmountCents).toBe(before.originalAmountCents); expect(reversed.effectiveAmountCents).toBe(before.effectiveAmountCents); expect(reversed.adjustments).toHaveLength(2);
  });
  it('does not report healthy in degraded MQTT scenario', async () => { const result=await mockApi.setMockHealthScenario!('degraded'); expect(result.level).toBe('degraded'); expect(result.components.find((item)=>item.key==='mqtt')?.level).toBe('degraded'); });
  it('accepts only simulated command whitelist', async () => { await expect(mockApi.sendVehicleCommand({scenicAreaId:'tianmashan',vehicleId:'veh-0008',commandKey:'raw_topic',params:{},reason:'测试拒绝原始指令',idempotencyKey:crypto.randomUUID()})).rejects.toThrow(/白名单/); const command=await mockApi.sendVehicleCommand({scenicAreaId:'tianmashan',vehicleId:'veh-0008',commandKey:'query_status',params:{},reason:'测试查询状态',idempotencyKey:crypto.randomUUID()}); expect(command).toMatchObject({simulated:true,status:'sent'}); });
});
