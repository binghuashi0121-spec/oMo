const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createHmac, randomBytes } = require('node:crypto');
const { createRequire } = require('node:module');
const test = require('node:test');
const { createServer } = require('../../deploy/payment/internal-service/server');
const { callPaymentAcceptance, STAGING } = require('../../omo-mini-program/utils/paymentAcceptanceApi');
const { memoryDatabase } = require('../../omo-mqtt-bridge/test/payment-memory');
const { createPaymentService, RULES_VERSION } = require('../../omo-mqtt-bridge/paymentService');
const { restrictPaymentDatabase } = require('../../deploy/payment/internal-service/runtime-database');

test('internal service exposes status and refuses financial operations over HTTP', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const config = await fetch(`${base}/mqtt/payment/acceptance/config`);
  assert.equal(config.status, 200);
  assert.equal((await config.json()).data.enabled, false);
  for (const [path, code] of [
    ['notify/payment', 'FAIL'], ['notify/refund', 'FAIL'], ['acceptance/orders', 'PAYMENT_DISABLED']
  ]) {
    const result = await fetch(`${base}/mqtt/payment/${path}`, { method: 'POST', body: '{}' });
    assert.equal(result.status, 503);
    assert.match(result.headers.get('content-type'), /application\/json/);
    assert.equal((await result.json()).code, code);
  }
  const vehicle = await fetch(`${base}/mqtt/sendCommand`, { method: 'POST' });
  assert.equal(vehicle.status, 404);
  await vehicle.body.cancel();
  const rental = await fetch(`${base}/mqtt/payment/orders`, { method: 'POST' });
  assert.equal(rental.status, 404);
});

test('acceptance config remains readable when identity signing is unavailable', async t => {
  const requests = [];
  let envVersion = 'trial';
  t.mock.method(globalThis, 'fetch', () => { throw new Error('must use callContainer'); });
  globalThis.getApp = () => ({ globalData: { envVersion, environmentReady: true, cloudEnvId: STAGING } });
  globalThis.wx = { cloud: {
    callContainer(request) { requests.push(request); request.success({ data: { code: 0, data: { enabled: false } } }); },
    callFunction() { throw new Error('closed status needs no token'); }
  } };
  t.after(() => { delete globalThis.getApp; delete globalThis.wx; });
  const path = '/payment/acceptance/config';
  assert.equal((await callPaymentAcceptance({ path })).data.enabled, false);
  assert.equal(requests[0].header['X-WX-SERVICE'], 'payment-acceptance-staging');
  assert.equal(requests[0].config.env, STAGING);
  assert.equal(requests[0].path, '/mqtt/payment/acceptance/config');
  await assert.rejects(callPaymentAcceptance({ path: '/sendCommand' }));
  envVersion = 'release';
  await assert.rejects(callPaymentAcceptance({ path }));
  assert.equal(requests.length, 1);
});

test('financial requests use the trusted identity function and fail closed when it fails', async t => {
  const requests = [];
  const commands = [];
  let serviceReady = false;
  globalThis.getApp = () => ({ globalData: { envVersion: 'trial', environmentReady: true, cloudEnvId: STAGING } });
  globalThis.wx = { cloud: {
    async callFunction(request) {
      assert.equal(request.name, 'paymentIdentity');
      assert.equal(request.config.env, STAGING);
      assert.equal(request.data.action, 'acceptancePayment');
      commands.push(request.data.command);
      if (!serviceReady) throw new Error('identity unavailable');
      return { result: { code: 0, data: {} } };
    },
    callContainer(request) {
      requests.push(request);
      request.success({ data: { code: 'PAYMENT_IDENTITY_REQUIRED' } });
    }
  } };
  t.after(() => { delete globalThis.getApp; delete globalThis.wx; });
  const order = { path: '/payment/acceptance/orders', method: 'POST', data: { idempotencyKey: 'synthetic-key' } };
  await assert.rejects(callPaymentAcceptance(order), /支付验收服务暂未响应/);
  assert.equal(requests.length, 0);
  serviceReady = true;
  await callPaymentAcceptance({ path: '/payment/acceptance/config' });
  assert.equal(requests[0].header['x-omo-payment-token'], undefined);
  await callPaymentAcceptance(order);
  assert.equal(requests.length, 1);
  assert.deepEqual(commands, [{ operation: 'create', input: order.data }, { operation: 'config', input: {} },
    { operation: 'create', input: order.data }]);
});

test('isolated HTTP service accepts signed checkout identity and only processes acceptance callbacks', async t => {
  const appId = 'wx6443442c17eb3220';
  const openid = 'synthetic-user';
  const key = randomBytes(32);
  const now = () => Date.parse('2026-11-06T06:00:00Z');
  const iat = now() / 1000;
  const old = { TCB_ENV: process.env.TCB_ENV, WECHAT_APP_ID: process.env.WECHAT_APP_ID };
  Object.assign(process.env, { TCB_ENV: STAGING, WECHAT_APP_ID: appId });
  t.after(() => Object.entries(old).forEach(([name, value]) => {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }));
  const env = { TCB_ENV: STAGING, WECHAT_APP_ID: appId, PAYMENT_IDENTITY_HMAC_KEY: key.toString('base64'),
    WECHAT_PAY_LIVE_APPROVED: 'true', WECHAT_PAY_RULES_VERSION: RULES_VERSION, PAYMENT_ACCEPTANCE_ENABLED: 'true',
    PAYMENT_ACCEPTANCE_OPENIDS: openid, PAYMENT_ACCEPTANCE_AUTHORIZATION_REF: 'test/acceptance',
    PAYMENT_ACCEPTANCE_EXPIRES_AT: '2026-11-06T07:00:00Z', PAYMENT_ACCEPTANCE_AMOUNT_FEN: '100' };
  const payload = Buffer.from(JSON.stringify({ issuer: 'omo-payment-identity-v1', appid: appId, env: STAGING, openid, iat, exp: iat + 300 })).toString('base64url');
  const token = payload + '.' + createHmac('sha256', key).update(payload).digest('base64url');
  const serviceRequire = createRequire(require.resolve('../../deploy/payment/internal-service/package.json'));
  const loadSdk = createRequire(serviceRequire.resolve('@cloudbase/node-sdk'));
  const { Db } = loadSdk('@cloudbase/database');
  const cloud = serviceRequire('@cloudbase/node-sdk').init({ env: STAGING });
  assert.ok(cloud.database() instanceof Db);
  const db = memoryDatabase({}, true, loadSdk);
  const provider = { enabled: true, appId, mchId: 'fixture',
    createJsapi: async p => { assert.equal(p.amountFen, 100); assert.match(p.description, /1元/); return { prepay_id: 'fixture' }; },
    buildClientPayment: () => ({ package: 'prepay_id=fixture' }),
    verifyNotification: ({ headers, rawBody }) => {
      assert.equal(headers['x-fixture-signature'], 'verified-fixture');
      assert.ok(Buffer.isBuffer(rawBody));
      return JSON.parse(rawBody);
    } };
  const server = createServer({ env, db, provider, now }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/mqtt/payment';
  const headers = { 'content-type': 'application/json', 'x-wx-env': STAGING, 'x-wx-source': 'wx_client',
    'x-wx-openid': openid, 'x-wx-appid': appId };
  const send = (path, data, auth = {}) => fetch(base + path, { method: 'POST', headers: { ...headers, ...auth }, body: JSON.stringify(data) });
  const input = { idempotencyKey: 'fixture-key' };
  assert.equal((await send('/acceptance/orders', input)).status, 401);
  const legacy = { 'x-omo-payment-token': token };
  const oldConfig = await (await fetch(base + '/acceptance/config', { headers: { ...headers, ...legacy } })).json();
  assert.equal(oldConfig.data.enabled, false);
  assert.equal((await send('/acceptance/orders', input, legacy)).status, 409);
  const signed = { ...legacy, 'x-omo-acceptance-version': '2' };
  // The actual iPhone container call previously arrived with source 'other'.
  // A valid token still cannot authorize that request or a different customer.
  for (const mismatch of [{ 'x-wx-source': 'other' }, { 'x-wx-openid': 'another-synthetic-user' }]) {
    const rejected = await send('/acceptance/orders', input, { ...signed, ...mismatch });
    assert.equal(rejected.status, 401);
    assert.equal((await rejected.json()).code, 'PAYMENT_IDENTITY_REQUIRED');
  }
  assert.equal(Object.keys(db.dump().payment_orders || {}).length, 0);
  assert.equal((await send('/acceptance/orders', { ...input, amountFen: 1 }, signed)).status, 409);
  const order = await (await send('/acceptance/orders', input, signed)).json();
  const repeated = await (await send('/acceptance/orders', input, signed)).json();
  assert.equal(order.code, 0);
  assert.equal(order.data.paymentId, repeated.data.paymentId);
  const notice = { eventType: 'TRANSACTION.SUCCESS', resource: { appid: appId, mchid: provider.mchId,
    out_trade_no: order.data.paymentId, payer: { openid }, amount: { total: 100, payer_total: 100, currency: 'CNY' },
    trade_type: 'JSAPI', trade_state: 'SUCCESS', transaction_id: 'fixture-transaction' } };
  assert.equal((await send('/notify/payment', notice)).status, 400);
  for (let n = 0; n < 2; n++) assert.equal((await send('/notify/payment', notice, { 'x-fixture-signature': 'verified-fixture' })).status, 204);
  assert.equal(Object.values(db.dump().payment_refunds).length, 1);
  assert.equal(Object.values(db.dump().payment_refunds)[0].amountFen, 100);
  const refund = Object.values(db.dump().payment_refunds)[0];
  let refundRequests = 0;
  provider.requestRefund = async input => {
    refundRequests++;
    assert.equal(input.amountFen, 100);
    assert.equal(input.outRefundNo, refund.outRefundNo);
    return { out_trade_no: order.data.paymentId, out_refund_no: input.outRefundNo,
      transaction_id: 'fixture-transaction', refund_id: 'fixture-refund', status: 'PROCESSING',
      amount: { total: 100, refund: 100, currency: 'CNY' } };
  };
  // A closed new-order gate must still allow recovery of the accepted refund.
  env.PAYMENT_ACCEPTANCE_ENABLED = 'false';
  const worker = createPaymentService({ env, db: restrictPaymentDatabase(db), provider, now,
    acceptanceOnly: true, identityReady: true });
  await worker.sweep();
  await worker.sweep();
  assert.equal(refundRequests, 1);
  assert.equal(db.dump().payment_orders[order.data.paymentId].refundStatus, 'processing');
  const refundNotice = { eventType: 'REFUND.SUCCESS', resource: {
    out_trade_no: order.data.paymentId, out_refund_no: refund.outRefundNo, mchid: provider.mchId,
    transaction_id: 'fixture-transaction', refund_id: 'fixture-refund', refund_status: 'SUCCESS',
    amount: { total: 100, refund: 100, currency: 'CNY' } } };
  for (let n = 0; n < 2; n++) assert.equal((await send('/notify/refund', refundNotice,
    { 'x-fixture-signature': 'verified-fixture' })).status, 204);
  assert.equal(db.dump().payment_orders[order.data.paymentId].refundStatus, 'success');
  assert.equal(db.dump().payment_orders[order.data.paymentId].receiptConfirmedAt, undefined);
  assert.deepEqual(Object.keys(db.dump()).sort(), ['payment_acceptance_campaigns', 'payment_customer_locks',
    'payment_orders', 'payment_refunds', 'payment_transactions']);
  assert.equal(db.dump().trips, undefined);
});
