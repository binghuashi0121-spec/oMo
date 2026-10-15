const test = require('node:test');
const assert = require('node:assert/strict');
const { createPaymentService, RULES_VERSION, settlementAmounts } = require(process.env.OMO_PAYMENT_SERVICE_UNDER_TEST || '../paymentService');
const { memoryDatabase } = require('./payment-memory');

function fixture(sdkStyle = false) {
  let time = Date.parse('2026-10-14T08:00:00Z');
  const db = memoryDatabase({ vehicles: { car: { ugvID: 'OMO_0008', scenicAreaId: 'tianmashan', status: 'available', lat: 28.18, lng: 112.94, lastReportAt: time, statusInfo: { total_metre: 1000 } } } }, sdkStyle);
  const transactions = {}, refunds = {}, calls = { create: 0, refund: 0, close: 0 };
  const provider = {
    enabled: true, appId: 'wx6443442c17eb3220', mchId: '1234567890',
    async createJsapi(p) { calls.create++; transactions[p.outTradeNo] ||= { trade_state: 'NOTPAY' }; return { prepay_id: 'wx_prepay' }; },
    async queryPayment(id) { if (!transactions[id]) throw Object.assign(new Error('missing'), { code: 'ORDER_NOT_EXIST' }); return transactions[id]; },
    async closePayment(id) { calls.close++; if (transactions[id]?.trade_state === 'SUCCESS') throw Object.assign(new Error('paid'), { code: 'ORDERPAID' }); transactions[id] = { trade_state: 'CLOSED' }; },
    buildClientPayment() { return { package: 'prepay_id=wx_prepay' }; },
    async requestRefund(p) { calls.refund++; const payment = transactions[p.outTradeNo]; return refunds[p.outRefundNo] ||= { out_refund_no: p.outRefundNo, out_trade_no: p.outTradeNo, transaction_id: payment.transaction_id, refund_id: `wx_${p.outRefundNo}`, amount: { total: p.totalFen, refund: p.amountFen, currency: 'CNY' }, status: 'PROCESSING' }; },
    async queryRefund(id) { return refunds[id]; }
  };
  const env = { TCB_ENV: 'omo-test', WECHAT_PAY_LIVE_APPROVED: 'true', WECHAT_PAY_ACCEPT_NEW_ORDERS: 'true', WECHAT_PAY_RULES_VERSION: RULES_VERSION, PAYMENT_ODOMETER_VERIFIED: 'true', PAYMENT_ODOMETER_FIELD: 'total_metre', PAYMENT_ODOMETER_MAX_SPEED_MPS: '5', PAYMENT_ODOMETER_MAX_GAP_MS: '60000', PAYMENT_ODOMETER_EVIDENCE_REF: 'synthetic-test-policy-not-real-acceptance' };
  const service = createPaymentService({ db, provider, env, now: () => time, identityReady: true, isVehicleControlReady: () => true });
  const create = () => service.create({ openid: 'user-one', ugvID: 'OMO_0008', idempotencyKey: 'request-key-one' });
  const success = id => transactions[id] = { appid: provider.appId, mchid: provider.mchId, out_trade_no: id, payer: { openid: 'user-one' }, amount: { total: 20000, payer_total: 20000, currency: 'CNY' }, trade_state: 'SUCCESS', trade_type: 'JSAPI', transaction_id: `wx_${id}`, success_time: new Date(time).toISOString() };
  return { db, service, provider, env, calls, transactions, refunds, create, success, now: () => time, advance: async (ms, targetReading) => {
    const start = time, initial = db.dump().vehicles.car.statusInfo.total_metre;
    while (time < start + ms) {
      time = Math.min(time + 30000, start + ms);
      const reading = targetReading == null ? initial : initial + (targetReading - initial) * (time - start) / ms;
      await db.runTransaction(async tx => {
        const vehicle = (await tx.collection('vehicles').doc('car').get()).data;
        const updated = { ...vehicle, lastReportAt: time, statusInfo: { total_metre: reading } };
        await service.recordMeterSample(tx, updated, time);
        await tx.collection('vehicles').doc('car').update({ lastReportAt: time, statusInfo: updated.statusInfo });
      });
    }
  } };
}
test('disabled by default; money and credentials alone do not enable payments', async () => {
  const f = fixture(); const service = createPaymentService({ db: f.db, provider: f.provider, env: {} });
  assert.equal(service.enabled, false);
  await assert.rejects(service.create({}), { code: 'PAYMENT_DISABLED' });
});
test('reserve once under concurrent clicks; no trip exists until server-verified payment', async () => {
  const f = fixture(); const [a,b] = await Promise.all([f.create(),f.create()]);
  assert.equal(a.paymentId,b.paymentId); assert.equal(Object.keys(f.db.dump().payment_orders).length,1);
  assert.equal(Object.keys(f.db.dump().trips || {}).length,0); assert.equal(a.amountFen,20000);
  await Promise.all([f.service.applyPayment(f.success(a.paymentId)),f.service.applyPayment(f.success(a.paymentId))]);
  assert.equal(Object.keys(f.db.dump().trips).length,1);
  const view = await f.service.sync(a.paymentId,'user-one'); assert.equal(view.fulfillmentStatus,'ready');
  await assert.rejects(f.service.sync(a.paymentId,'user-two'), { code: 'PAYMENT_NOT_FOUND' });
});
test('vehicle reservation blocks a second payer and user lock blocks another payment key', async () => {
  const f=fixture();await f.create();
  await assert.rejects(f.service.create({openid:'user-two',ugvID:'OMO_0008',idempotencyKey:'request-key-two'}), {code:'PAYMENT_VEHICLE_UNAVAILABLE'});
  await assert.rejects(f.service.create({openid:'user-one',ugvID:'OMO_0008',idempotencyKey:'request-key-two'}), {code:'PAYMENT_PENDING_EXISTS'});
});
test('amount, currency, merchant, appid, payer and transaction ID are verified atomically', async () => {
  const f=fixture(); const p=await f.create(); const good=f.success(p.paymentId);
  for(const patch of [{appid:'other'}, {mchid:'other'}, {payer:{openid:'other'}}, {amount:{total:1,currency:'CNY'}}, {amount:{total:20000,currency:'USD'}}, {transaction_id:''}]) {
    await assert.rejects(f.service.applyPayment({...good,...patch}),{code:'PAYMENT_TRANSACTION_MISMATCH'});
    assert.equal(Object.keys(f.db.dump().trips || {}).length,0);
  }
});
test('ambiguous create survives restart and retries same merchant order; no double debit ID', async () => {
  const f=fixture(); const create=f.provider.createJsapi; let failed=false;
  f.provider.createJsapi=async p=>{const response=await create(p);if(!failed){failed=true;throw new Error('connection lost');}return response;};
  await assert.rejects(f.create()); const active=await f.service.active('user-one');assert.equal(active.status,'pending');
  const retry=await f.service.retry(active.paymentId,'user-one');assert.equal(retry.paymentId,active.paymentId);assert.ok(retry.clientPayment);
});
test('cancel/close confirms WeChat before releasing reservation; delayed success refunds and never creates trip', async () => {
  const f=fixture();const p=await f.create();await f.service.close(p.paymentId,'user-one');
  assert.equal(f.db.dump().vehicles.car.activeReservationId,null);
  await f.service.applyPayment(f.success(p.paymentId));assert.equal(Object.keys(f.db.dump().trips || {}).length,0);
  const refund=Object.values(f.db.dump().payment_refunds)[0];assert.equal(refund.amountFen,20000);assert.equal(refund.status,'requested');
});
test('weak network closing holds vehicle; NOT_EXIST only frees after expiration grace', async () => {
  const f=fixture();const p=await f.create();delete f.transactions[p.paymentId];
  await assert.rejects(f.service.close(p.paymentId,'user-one'));assert.equal(f.db.dump().vehicles.car.activeReservationId,p.paymentId);
  await f.advance(661000);await f.service.close(p.paymentId,'user-one');assert.equal(f.db.dump().vehicles.car.activeReservationId,null);
});
test('scheduled sweep closes expired payment and does not depend on front-end returning', async () => {
  const f=fixture();const p=await f.create();await f.advance(601000);await f.service.sweep();
  assert.equal(f.db.dump().payment_orders[p.paymentId].status,'closed');assert.equal(f.calls.close,1);
});
test('paid vehicle failure uses durable full-refund outbox, not immediate refunded status', async () => {
  const f=fixture();const p=await f.create();await f.db.collection('vehicles').doc('car').update({faultCode:1});
  await f.service.applyPayment(f.success(p.paymentId));const r=Object.keys(f.db.dump().payment_refunds)[0];
  assert.equal(Object.keys(f.db.dump().trips || {}).length,0);
  await f.service.processRefund(r);assert.equal(f.db.dump().payment_refunds[r].status,'processing');
  await f.service.applyRefund({...f.refunds[r],status:'SUCCESS',success_time:new Date(f.now()).toISOString()});
  await f.service.applyRefund({...f.refunds[r],status:'PROCESSING'});assert.equal(f.db.dump().payment_refunds[r].status,'success');
});
test('cancel paid trip once, block starting and command authorization, keep vehicle quarantined', async () => {
  const f=fixture();const p=await f.create();await f.service.applyPayment(f.success(p.paymentId));const trip=Object.values(f.db.dump().trips)[0];
  const id=f.db.dump().payment_orders[p.paymentId].tripId;
  await Promise.all([f.service.cancelTrip(id,'user-one'),f.service.cancelTrip(id,'user-one')]);
  assert.equal(Object.keys(f.db.dump().payment_refunds).length,1);assert.ok(f.db.dump().vehicles.car.paymentHold);
  await assert.rejects(f.service.startTrip(id,'user-one'));await assert.rejects(f.service.assertPaidTrip({...trip,_id:id}));
});
test('end uses server odometer and integer fen, is idempotent, keeps refunds pending', async () => {
  const f=fixture();const p=await f.create();await f.service.applyPayment(f.success(p.paymentId));const id=f.db.dump().payment_orders[p.paymentId].tripId;
  await f.service.startTrip(id,'user-one');await f.advance(20*60000,2500);
  const [a,b]=await Promise.all([f.service.endTrip(id,'user-one'),f.service.endTrip(id,'user-one')]);
  assert.equal(a.settleId,b.settleId);assert.equal(a.totalFee,20);assert.equal(Object.keys(f.db.dump().trip_settlements).length,1);
  const s=f.db.dump().trip_settlements[a.settleId];assert.equal(s.refundAmountFen,18000);assert.equal(s.refundTime,null);assert.equal(s.paymentStatus,'paid');
});
test('200 yuan cap prevents supplemental collection; raw charge retained for audit', () => {
  const charge=settlementAmounts({startTime:new Date(0)},{trustedDistanceMeters:50000,parkingSessions:[]},86400000);
  assert.equal(charge.totalFen,20000);assert.equal(charge.extraPayFen,0);assert.equal(charge.refundFen,0);assert.ok(charge.capDiscountFen>0);
  assert.throws(()=>fixture().service.supplement(),{code:'PAYMENT_SUPPLEMENT_DISABLED'});
});
test('refund failure retries same ID and rejects mismatched financial notification', async () => {
  const f=fixture();const p=await f.create();await f.service.close(p.paymentId,'user-one');await f.service.applyPayment(f.success(p.paymentId));const id=Object.keys(f.db.dump().payment_refunds)[0];
  const original=f.provider.requestRefund;f.provider.requestRefund=async args=>{await original(args);throw new Error('lost response');};
  await assert.rejects(f.service.processRefund(id));assert.equal(f.db.dump().payment_refunds[id].status,'requested');
  f.provider.requestRefund=original;await f.advance(60000);await f.service.processRefund(id);assert.equal(Object.keys(f.refunds).length,1);
  await assert.rejects(f.service.applyRefund({...f.refunds[id],amount:{refund:1,total:20000}}),{code:'REFUND_TRANSACTION_MISMATCH'});
  await f.service.applyRefund({...f.refunds[id],status:'ABNORMAL'});assert.equal(f.db.dump().payment_refunds[id].status,'failed');
});
test('pause new orders preserves pending refunds and notifications', async () => {
  const f=fixture();const p=await f.create();await f.service.close(p.paymentId,'user-one');await f.service.applyPayment(f.success(p.paymentId));
  const service=createPaymentService({db:f.db,provider:f.provider,env:{...f.env,WECHAT_PAY_ACCEPT_NEW_ORDERS:'false'},now:f.now,identityReady:true,isVehicleControlReady:()=>true});
  assert.equal(service.enabled,false);assert.equal(service.processingEnabled,true);
  await assert.rejects(service.create({}),{code:'PAYMENT_NEW_ORDERS_PAUSED'});
  const id=Object.keys(f.db.dump().payment_refunds)[0];await service.processRefund(id);assert.equal(f.db.dump().payment_refunds[id].status,'processing');
});
test('initial mode command can be claimed once across concurrent requests', async () => {
  const f=fixture();const p=await f.create();await f.service.applyPayment(f.success(p.paymentId));const tripId=f.db.dump().payment_orders[p.paymentId].tripId;
  const results=await Promise.all([f.service.claimInitialCommand(tripId,'user-one'),f.service.claimInitialCommand(tripId,'user-one')]);
  assert.deepEqual(results.sort(),[false,true]);
});

test('actual current CloudBase Node SDK transaction class runs paid trip, settlement and refund lifecycle', async () => {
  const f=fixture(true);const p=await f.create();await f.service.applyPayment(f.success(p.paymentId));const tripId=f.db.dump().payment_orders[p.paymentId].tripId;
  await f.service.startTrip(tripId,'user-one');await f.advance(600000);
  const result=await f.service.endTrip(tripId,'user-one');assert.equal(result.totalFee,15);
  const refundId=Object.keys(f.db.dump().payment_refunds)[0];await f.service.processRefund(refundId);
  await f.service.applyRefund({...f.refunds[refundId],status:'SUCCESS',success_time:new Date(f.now()).toISOString()});
  assert.equal(f.db.dump().trip_settlements[result.settleId].settlementStatus,'refunded');
  assert.equal(await f.service.active('user-one'),null);
});

test('multiple reconciliation workers share a refund lease and never double-submit', async () => {
  const f=fixture();const p=await f.create();await f.service.close(p.paymentId,'user-one');await f.service.applyPayment(f.success(p.paymentId));const id=Object.keys(f.db.dump().payment_refunds)[0];
  await Promise.all([f.service.processRefund(id),f.service.processRefund(id)]);assert.equal(f.calls.refund,1);
});

const { replaySettlement } = require('../../scripts/payment/replay-settlement');
test('nonzero distance and paid parking replay from persisted chain; repeated end retains evidence', async () => {
  const f=fixture(true), p=await f.create(); await f.service.applyPayment(f.success(p.paymentId));
  const tripId=f.db.dump().payment_orders[p.paymentId].tripId;
  await f.service.startTrip(tripId,'user-one');
  await f.advance(10*60000,3500);
  const runtimeId=f.db.dump().trips[tripId].runtimeId;
  await f.service.updateRuntime(runtimeId,'user-one','start');
  await f.advance(6*60000);
  await f.service.updateRuntime(runtimeId,'user-one','end');
  const result=await f.service.endTrip(tripId,'user-one');
  const snapshot=f.db.dump(), settlement=snapshot.trip_settlements[result.settleId];
  const samples=Object.values(snapshot.trip_meter_samples);
  const replay=replaySettlement({settlement,samples});
  assert.equal(replay.distanceMeters,2500);assert.equal(replay.amounts.parkingFen,800);
  assert.equal(replay.amounts.totalFen,3100);assert.equal(replay.amounts.refundFen,16900);
  await f.service.endTrip(tripId,'user-one');assert.deepEqual(f.db.dump().trip_settlements[result.settleId].billingEvidence,settlement.billingEvidence);
  assert.throws(()=>replaySettlement({settlement,samples:samples.slice(1)}),/Incomplete/);
  const changed=structuredClone(samples);changed[1].sample.reading+=1;
  assert.throws(()=>replaySettlement({settlement,samples:changed}),/digest/);
  const changedBill=structuredClone(settlement);changedBill.refundAmountFen++;
  assert.throws(()=>replaySettlement({settlement:changedBill,samples}));
});
test('reset remains invalid after odometer recovers above original value; no settlement/refund', async () => {
  const f=fixture(),p=await f.create();await f.service.applyPayment(f.success(p.paymentId));
  const tripId=f.db.dump().payment_orders[p.paymentId].tripId;await f.service.startTrip(tripId,'user-one');
  await f.advance(30000,0);await f.advance(600000,3000);
  assert.equal(f.db.dump().trip_runtime[f.db.dump().trips[tripId].runtimeId].mileageInvalid,true);
  await assert.rejects(f.service.endTrip(tripId,'user-one'),{code:'PAYMENT_MILEAGE_UNVERIFIED'});
  assert.equal(Object.keys(f.db.dump().trip_settlements||{}).length,0);
  assert.equal(Object.keys(f.db.dump().payment_refunds||{}).length,0);
});
test('boolean approval alone, null meter, gaps and implausible jumps cannot authorize billing', async () => {
  const f=fixture();delete f.env.PAYMENT_ODOMETER_EVIDENCE_REF;
  await assert.rejects(f.create(),{code:'PAYMENT_MILEAGE_UNVERIFIED'});
  for (const anomaly of ['null','jump','gap']) {
    const f=fixture(),p=await f.create();await f.service.applyPayment(f.success(p.paymentId));
    const tripId=f.db.dump().payment_orders[p.paymentId].tripId;await f.service.startTrip(tripId,'user-one');
    const v=f.db.dump().vehicles.car;
    const time=f.now()+(anomaly==='gap'?120000:1000);
    const changed={...v,lastReportAt:time,statusInfo:{total_metre:anomaly==='null'?null:anomaly==='jump'?999999:1001}};
    await f.db.runTransaction(tx=>f.service.recordMeterSample(tx,changed,time));
    await assert.rejects(f.service.endTrip(tripId,'user-one'),{code:'PAYMENT_MILEAGE_UNVERIFIED'});
  }
});
test('parking overlap, missing starts, inverted and out-of-trip records reject automatic settlement', () => {
  for (const parkingSessions of [[{startAt:1000,endAt:500}], [{endAt:2000}], [{startAt:0,endAt:2000},{startAt:1000,endAt:3000}], [{startAt:2000,endAt:null}]]) {
    assert.throws(()=>settlementAmounts({startTime:0},{trustedDistanceMeters:0,parkingSessions,isTempParking:false},60000),{code:'PAYMENT_MILEAGE_UNVERIFIED'});
  }
});
test('billing boundaries: 1500m, one extra metre, five free parking minutes and one extra millisecond', () => {
  const trip={startTime:1}, end=600001;
  const at=distance=>settlementAmounts(trip,{trustedDistanceMeters:distance,parkingSessions:[]},end);
  assert.equal(at(1500).distanceFen,1000);assert.equal(at(1501).distanceFen,1500);
  const parking=duration=>settlementAmounts(trip,{trustedDistanceMeters:0,parkingSessions:[{startAt:1,endAt:1+duration}],isTempParking:false},end);
  assert.equal(parking(300000).parkingFen,0);assert.equal(parking(300001).parkingFen,800);
});
