const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { once } = require('node:events');
const express = require('express');
const { registerPaymentGateway } = require('../paymentGateway');
const { registerTripGatewayRoutes } = require('../tripGateway');
const { createPaymentIdentityVerifier } = require('../paymentIdentity');
const { createRentalPaymentFixture } = require('./payment-rental-fixture');

const testEnv = 'omo-test';
const appId = 'wx6443442c17eb3220';
const customer = 'user-one';
const vehicleId = 'OMO_0008';
const identityKey = Buffer.alloc(32, 13);
const previousEnv = { TCB_ENV: process.env.TCB_ENV, WECHAT_APP_ID: process.env.WECHAT_APP_ID };

before(() => {
  process.env.TCB_ENV = testEnv;
  process.env.WECHAT_APP_ID = appId;
});
after(() => {
  for (const [name, value] of Object.entries(previousEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

function signIdentity(openid, now) {
  const issued = Math.floor(now / 1000);
  const payload = Buffer.from(JSON.stringify({ openid, env: testEnv, appid: appId,
    issuer: 'omo-payment-identity-v1', iat: issued, exp: issued + 300 })).toString('base64url');
  const signature = createHmac('sha256', identityKey).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

async function mountRentalRoutes(t) {
  const fixture = createRentalPaymentFixture(true);
  const { db, service, provider, now } = fixture;
  const identity = createPaymentIdentityVerifier({ TCB_ENV: testEnv, WECHAT_APP_ID: appId,
    PAYMENT_IDENTITY_HMAC_KEY: identityKey.toString('base64') }, now);
  provider.verifyNotification = ({ headers, rawBody }) => {
    if (headers['x-omo-local-test-notification'] !== 'mock' || !Buffer.isBuffer(rawBody)) throw Error('Expected a synthetic notification');
    return JSON.parse(rawBody);
  };

  const app = express();
  app.use(express.json({ verify(req, _res, body) { req.rawBody = Buffer.from(body); } }));
  registerPaymentGateway(app, { service, provider, identityVerifier: identity });
  registerTripGatewayRoutes(app, { db, paymentService: service, paymentIdentity: identity,
    withTimeout: promise => promise, dbQueryTimeoutMs: 1000, isMqttConnected: () => false });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/mqtt`;

  async function request(method, path, data, headers) {
    const response = await fetch(url + path, { method, headers: { 'Content-Type': 'application/json', ...headers },
      body: data === undefined ? undefined : JSON.stringify(data), signal: AbortSignal.timeout(8000) });
    return { status: response.status, body: response.status === 204 ? null : await response.json() };
  }
  function owned(method, path, data, openid = customer, signed = true) {
    return request(method, path, data, { 'x-wx-env': testEnv, 'x-wx-appid': appId, 'x-wx-source': 'wx_client',
      'x-wx-openid': openid, ...(signed ? { 'x-omo-payment-token': signIdentity(openid, now()) } : {}) });
  }
  function notify(kind, eventType, resource) {
    return request('POST', `/payment/notify/${kind}`, { eventType, resource }, { 'x-omo-local-test-notification': 'mock' });
  }
  async function openOrder() {
    return responseData(await owned('POST', '/payment/orders', { ugvID: vehicleId, idempotencyKey: 'rental-order-same-key' }));
  }
  async function confirmPayment(paymentId) {
    const event = fixture.success(paymentId);
    const results = await Promise.all([notify('payment', 'TRANSACTION.SUCCESS', event), notify('payment', 'TRANSACTION.SUCCESS', event)]);
    assert.deepEqual(results.map(result => result.status), [204, 204]);
    return responseData(await owned('GET', `/payment/orders/${paymentId}`));
  }
  async function finishRefund(refundId, amountFen) {
    assert.equal(db.dump().payment_refunds[refundId].amountFen, amountFen);
    await service.sweep();
    assert.equal(db.dump().payment_refunds[refundId].status, 'processing');
    const refund = { ...fixture.refunds[refundId], mchid: provider.mchId, status: 'SUCCESS', refund_status: 'SUCCESS',
      success_time: new Date(now()).toISOString() };
    const results = await Promise.all([notify('refund', 'REFUND.SUCCESS', refund), notify('refund', 'REFUND.SUCCESS', refund)]);
    assert.deepEqual(results.map(result => result.status), [204, 204]);
    assert.equal(db.dump().payment_refunds[refundId].status, 'success');
    assert.equal(fixture.calls.refund, 1);
  }
  return { ...fixture, owned, openOrder, confirmPayment, finishRefund };
}

function responseData(response) {
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.code, 0);
  return response.body.data;
}

function vehicleRemainsHeld(state, tripId) {
  assert.equal(state.vehicles.car.activeOrderId, tripId);
  assert.equal(state.vehicles.car.status, 'maintenance');
  assert.ok(state.vehicles.car.paymentHold);
}

test('ordinary rental routes settle one paid trip for ¥31 and refund ¥169 from verified telemetry', async t => {
  const f = await mountRentalRoutes(t);
  const [initial, repeated] = await Promise.all([f.openOrder(), f.openOrder()]);
  assert.equal(initial.paymentId, repeated.paymentId);
  assert.equal(initial.amountFen, 20000);
  assert.equal(initial.status, 'pending');
  assert.equal(Object.keys(f.db.dump().trips || {}).length, 0);
  assert.equal(responseData(await f.owned('GET', '/payment/active')).paymentId, initial.paymentId);

  const paid = await f.confirmPayment(initial.paymentId);
  const { tripId, runtimeId } = paid.trip;
  assert.equal(paid.trip.status, 'waiting_pickup');
  assert.equal(Object.keys(f.db.dump().trips).length, 1);
  assert.equal((await f.owned('POST', '/trip/start', { tripId }, customer, false)).status, 401);
  assert.equal(await f.service.claimInitialCommand(tripId, customer), true);
  assert.equal(await f.service.claimInitialCommand(tripId, customer), false);
  responseData(await f.owned('POST', '/trip/start', { tripId }));
  await f.advance(10 * 60000, 3500);
  responseData(await f.owned('POST', '/trip/runtime', { runtimeId, parkingAction: 'start', distanceIncrement: 99999 }));
  await f.advance(6 * 60000);
  responseData(await f.owned('POST', '/trip/runtime', { runtimeId, parkingAction: 'end' }));
  const finished = await Promise.all([f.owned('POST', '/trip/end', { tripId, distance: 99 }), f.owned('POST', '/trip/end', { tripId })]);
  const [settled, repeatedEnd] = finished.map(responseData);
  assert.equal(settled.settleId, repeatedEnd.settleId);
  assert.equal(settled.totalFee, 31);

  const state = f.db.dump();
  assert.equal(Object.keys(state.payment_orders).length, 1);
  assert.equal(Object.keys(state.trip_settlements).length, 1);
  assert.equal(Object.keys(state.payment_refunds).length, 1);
  assert.equal(Object.keys(state.payment_transactions).length, 1);
  const payment = state.payment_orders[initial.paymentId];
  const settlement = state.trip_settlements[settled.settleId];
  assert.equal(settlement.paymentId, initial.paymentId);
  assert.equal(settlement.tripId, tripId);
  assert.equal(settlement.transactionId, payment.transactionId);
  assert.equal(settlement.refundAmountFen, 16900);
  assert.equal(settlement.refundStatus, 'requested');
  assert.equal(state.trips[tripId].distanceKm, 2.5);
  assert.equal(state.payment_refunds[payment.refundId].outTradeNo, payment.outTradeNo);
  await f.finishRefund(payment.refundId, 16900);
  assert.equal(f.db.dump().trip_settlements[settled.settleId].settlementStatus, 'refunded');
  assert.equal(responseData(await f.owned('GET', `/payment/orders/${initial.paymentId}`)).refundStatus, 'success');
  vehicleRemainsHeld(f.db.dump(), tripId);
  const next = await f.owned('POST', '/payment/orders', { ugvID: vehicleId, idempotencyKey: 'second-customer-key' }, 'user-two');
  assert.equal(next.body.code, 'PAYMENT_VEHICLE_UNAVAILABLE');
});

test('a paid rental at the ¥200 ceiling issues neither a refund nor a supplemental charge', async t => {
  const f = await mountRentalRoutes(t);
  const { paymentId } = await f.openOrder();
  const { tripId } = await f.confirmPayment(paymentId);
  responseData(await f.owned('POST', '/trip/start', { tripId }));
  await f.advance(120 * 60000, 33400);
  const ended = responseData(await f.owned('POST', '/trip/end', { tripId }));
  const state = f.db.dump();
  const settlement = state.trip_settlements[ended.settleId];
  assert.equal(settlement.rawAmountFen, 22500);
  assert.equal(settlement.effectiveAmountCents, 20000);
  assert.equal(settlement.capDiscountFen, 2500);
  assert.equal(settlement.extraPayAmountFen, 0);
  assert.equal(settlement.refundAmountFen, 0);
  assert.equal(Object.keys(state.payment_refunds || {}).length, 0);
  assert.equal((await f.owned('POST', '/payment/supplements', {})).body.code, 'PAYMENT_SUPPLEMENT_DISABLED');
  vehicleRemainsHeld(state, tripId);
});

test('a vehicle that becomes unavailable before payment confirmation triggers one automatic full refund', async t => {
  const f = await mountRentalRoutes(t);
  const { paymentId } = await f.openOrder();
  await f.db.collection('vehicles').doc('car').update({ faultCode: 1 });
  const paid = await f.confirmPayment(paymentId);
  assert.equal(paid.trip, null);
  assert.equal(paid.refundStatus, 'requested');
  assert.equal(Object.keys(f.db.dump().payment_refunds).length, 1);
  await f.finishRefund(paid.refundId, 20000);
  assert.equal(responseData(await f.owned('GET', `/payment/orders/${paymentId}`)).refundStatus, 'success');
});

test('failed pickup can wait, then repeated cancellation returns the same full refund and latest state', async t => {
  const f = await mountRentalRoutes(t);
  const { paymentId } = await f.openOrder();
  const { tripId } = await f.confirmPayment(paymentId);
  assert.equal(await f.service.claimInitialCommand(tripId, customer), true);
  // Model a failed transport attempt. Checking the paid order must leave the choice with its owner.
  await f.service.sweep();
  assert.equal(responseData(await f.owned('GET', `/payment/orders/${paymentId}`)).trip.status, 'waiting_pickup');
  assert.equal(Object.keys(f.db.dump().payment_refunds || {}).length, 0);

  const cancellations = await Promise.all([f.owned('POST', '/trip/cancel', { tripId }), f.owned('POST', '/trip/cancel', { tripId })]);
  const refundIds = Object.keys(f.db.dump().payment_refunds);
  assert.equal(refundIds.length, 1);
  const [refundId] = refundIds;
  for (const result of cancellations.map(responseData)) {
    assert.equal(result.refundStatus, 'requested');
    assert.equal(result.refundId, refundId);
  }
  await f.service.sweep();
  const processing = responseData(await f.owned('POST', '/trip/cancel', { tripId }));
  assert.equal(processing.refundStatus, 'processing');
  assert.equal(processing.refundId, refundId);
  await f.finishRefund(refundId, 20000);
  const afterRefund = responseData(await f.owned('POST', '/trip/cancel', { tripId }));
  assert.equal(afterRefund.refundStatus, 'success');
  assert.equal(afterRefund.refundId, refundId);
  assert.equal(f.db.dump().trips[tripId].startTime, null);
  assert.equal(Object.keys(f.db.dump().trip_settlements || {}).length, 0);
  vehicleRemainsHeld(f.db.dump(), tripId);
});

test('a paid pickup timeout settles the original full refund without a client cancellation', async t => {
  const f = await mountRentalRoutes(t);
  const { paymentId } = await f.openOrder();
  const { tripId } = await f.confirmPayment(paymentId);
  await f.advance(10 * 60000 + 1);
  await f.service.sweep();
  const state = f.db.dump();
  const { refundId } = state.payment_orders[paymentId];
  assert.equal(state.trips[tripId].status, 'cancelled');
  assert.equal(state.trips[tripId].startTime, null);
  assert.equal(Object.keys(state.payment_refunds).length, 1);
  await f.finishRefund(refundId, 20000);
  vehicleRemainsHeld(f.db.dump(), tripId);
});

for (const anomaly of ['reset', 'jump', 'expired telemetry']) {
  test(`rental end with ${anomaly} retains payment and occupation for review`, async t => {
    const f = await mountRentalRoutes(t);
    const { paymentId } = await f.openOrder();
    const { tripId } = await f.confirmPayment(paymentId);
    responseData(await f.owned('POST', '/trip/start', { tripId }));
    if (anomaly === 'expired telemetry') {
      await f.db.collection('vehicles').doc('car').update({ lastReportAt: f.now() - 61000 });
    } else {
      await f.advance(5000, anomaly === 'reset' ? 0 : 99999);
    }
    const result = await f.owned('POST', '/trip/end', { tripId, distance: 1 });
    assert.equal(result.status, 409);
    assert.equal(result.body.code, anomaly === 'expired telemetry' ? 'PAYMENT_VEHICLE_UNAVAILABLE' : 'PAYMENT_MILEAGE_UNVERIFIED');
    const state = f.db.dump();
    assert.equal(state.trips[tripId].status, 'active');
    assert.equal(state.payment_orders[paymentId].status, 'success');
    assert.equal(state.vehicles.car.activeOrderId, tripId);
    assert.equal(Object.keys(state.trip_settlements || {}).length, 0);
    assert.equal(Object.keys(state.payment_refunds || {}).length, 0);
  });
}
