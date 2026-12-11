'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const shared = require('../phase-one-simulation/simulation');
const { fixedIds, VEHICLE } = require('./ride');
const { fixture } = require('./test-fixture');
const ids = fixedIds(shared);

test('requires native identity, live phone session, tester, target vehicle and a single scoped batch', async () => {
  const f = fixture(), before=structuredClone(f.tables);
  assert.equal((await f.call('/trip/active',{}, {context:{}})).code,401);
  assert.equal((await f.call('/trip/active',{}, {env:{...f.env,SCAN_RIDE_TESTER_ID:'other'}})).code,403);
  assert.equal((await f.call('/trip/active',{}, {event:{token:'session_'+'e'.repeat(64),path:'/trip/active',data:{}}})).code,401);
  for(const [path,data] of [['/trip/unlock',{ugvID:'real_car'}],['/trip/runtime',{runtimeId:ids.runtimeId,parkingAction:'start',operationId:'abc',distance:2400}],
    ['/payment/create',{}],['/sendCommand',{}]]) assert.equal((await f.call(path,data)).code,400);
  assert.equal((await f.call('/trip/unlock',{ugvID:VEHICLE},{env:{...f.env,SCAN_RIDE_CREATE_ENABLED:'false'}})).code,403);
  assert.equal((await f.call('/trip/detail',{tripId:'another-trip'})).code,404);
  assert.deepEqual(f.tables,before);
  assert.equal((await f.call('/vehicles/available')).data[0].ugvID,VEHICLE);
});

test('switches create exactly one measured parking interval and one idempotent non-cash settlement', async () => {
  const f=fixture(), trip={tripId:ids.orderId};
  const concurrent=await Promise.all([f.call('/trip/unlock',{ugvID:VEHICLE}),f.call('/trip/unlock',{ugvID:VEHICLE})]);
  assert(concurrent.every(x=>x.code===0 && x.data.tripId===ids.orderId));
  await f.start();
  assert.equal((await f.call('/trip/active')).data.status,'active');
  assert.equal((await f.call('/trip/end',trip)).code,409);
  assert.equal((await f.park('end','too_early')).code,409);
  const opened=await f.park('start','phone_first');
  assert.equal(opened.data.isTempParking,true);
  await f.park('start','phone_first'); await f.park('start','another_tap');
  assert.equal((await f.call('/trip/detail',trip)).data.runtime.parkingSessions.length,1);
  const resumed=await f.park('end','phone_second');
  assert.equal(resumed.data.isTempParking,false);
  await f.park('end','phone_second');await f.park('start','phone_first');
  assert.equal((await f.park('start','new_third_action')).code,409);
  f.failNext('vehicles');
  assert.equal((await f.call('/trip/end',trip)).code,503);
  assert.equal(f.tables.get(f.k('vehicles',VEHICLE)).activeOrderId,ids.orderId);
  assert(!f.tables.has(f.k('trip_settlements',ids.settleId)));
  const ends=await Promise.all([f.call('/trip/end',trip),f.call('/trip/end',trip)]);
  assert(ends.every(x=>x.code===0 && x.data.totalFee===29 && x.data.settleId===ids.settleId));
  const d=(await f.call('/trip/detail',trip)).data;
  assert.equal(d.settlement.orderNo,d.trip.orderNo);
  assert.equal(d.runtime.parkingSessions.length,1);
  const [p]=d.runtime.parkingSessions;
  assert.equal(Number(p.endAt)-Number(p.startAt),360000);
  assert.equal(d.simulationNowMs-Number(d.trip.startTime),720000);
  assert.equal(d.runtime.distanceMetersRaw,2400);
  assert.deepEqual([d.settlement.fee.timeFee.amount,d.settlement.fee.distanceFee.amount,d.settlement.fee.parkingFee.amount,d.settlement.total],[6,15,8,29]);
  assert.equal(d.billing.effectiveAmountCents,2900);assert.equal(d.settlement.actualPaidFen,0);
  assert.equal(d.trip.status,'completed');assert.equal(d.trip.openid,undefined);
  assert.equal((await f.call('/trip/active')).data,null);
  assert.equal((await f.call('/trip/list')).data.length,1);
  assert.equal((await f.call('/vehicles/available')).data.length,1);
  assert.equal((await f.call('/trip/unlock',{ugvID:VEHICLE})).code,409);
  assert.equal([...f.tables.keys()].filter(k=>k.startsWith('payment_')).length,0);
});

test('wrong ownership or a missing runtime fails without releasing the vehicle', async () => {
  const f=fixture();await f.start();
  const v=f.tables.get(f.k('vehicles',VEHICLE));v.activeOrderId='another_trip';
  assert.equal((await f.call('/trip/start',{tripId:ids.orderId})).code,409);
  assert.equal(v.activeOrderId,'another_trip');
  f.tables.get(f.k('vehicles',VEHICLE)).activeOrderId=ids.orderId;
  f.tables.delete(f.k('trip_runtime',ids.runtimeId));
  assert.equal((await f.park('start','one')).code,409);
});
