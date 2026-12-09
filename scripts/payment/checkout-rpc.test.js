'use strict';

const { once } = require('node:events');
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { createServer } = require('../../deploy/payment/internal-service/server');
const { createHandler } = require('../../omo-mini-program/cloudfunctions/paymentIdentity');
const protocol = require('../../omo-mini-program/cloudfunctions/paymentIdentity/checkout-protocol');
const { RULES_VERSION } = require('../../omo-mqtt-bridge/paymentService');
const { memoryDatabase } = require('../../omo-mqtt-bridge/test/payment-memory');

const { STAGING_ENV, APP_ID, PATH } = protocol;
const openid = 'synthetic-payer';
const reference = 'I' + 'ab'.repeat(14);
const url = 'https://payment-acceptance-staging-fixture.sh.run.tcloudbase.com' + PATH;
const clock = Date.parse('2026-11-23T10:00:00Z');

async function fixture(t, options = {}) {
  const key = randomBytes(32), encoded = key.toString('base64');
  const legacy = randomBytes(32).toString('base64'), preparation = randomBytes(32).toString('base64');
  const env = { TCB_ENV: STAGING_ENV, WECHAT_APP_ID: APP_ID, PAYMENT_IDENTITY_HMAC_KEY: legacy,
    PAYMENT_IDENTITY_PREPARATION_HMAC_KEY: preparation, PAYMENT_IDENTITY_PREPARATION_RPC_ENABLED: 'true',
    PAYMENT_ACCEPTANCE_CHECKOUT_HMAC_KEY: encoded, PAYMENT_ACCEPTANCE_CHECKOUT_PREPARATION_REF: reference,
    PAYMENT_ACCEPTANCE_CHECKOUT_RPC_ENABLED: 'true', PAYMENT_ACCEPTANCE_CHECKOUT_PREFLIGHT: 'true',
    WECHAT_PAY_ENABLED: 'false', WECHAT_PAY_LIVE_APPROVED: 'false', WECHAT_PAY_ACCEPT_NEW_ORDERS: 'false',
    PAYMENT_ACCEPTANCE_ENABLED: 'false', PAYMENT_ACCEPTANCE_AMOUNT_FEN: '100', ...options.env };
  const db = memoryDatabase({ payment_customer_locks: { [reference]: {
    kind: 'acceptance_identity_preparation', preparationRef: reference, status: options.status || 'confirmed', openid,
    envId: STAGING_ENV, appId: APP_ID, sessionRef: 'original-identity-session', expiresAt: new Date(clock - 1000).toISOString()
  } } }, true);
  let providerCalls = 0;
  const provider = { enabled: env.WECHAT_PAY_ENABLED === 'true', appId: APP_ID, mchId: 'synthetic',
    createJsapi: async () => { providerCalls++; return { prepay_id: 'synthetic' }; },
    buildClientPayment: () => ({ package: 'prepay_id=synthetic' }) };
  const server = createServer({ env, db, provider, now: () => clock }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const transport = (body, path = PATH) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body) });
  const invoke = createHandler({ settings: { PAYMENT_ENV_ID: STAGING_ENV, PAYMENT_APP_ID: APP_ID,
    PAYMENT_IDENTITY_HMAC_KEY: legacy, PAYMENT_IDENTITY_PREPARATION_HMAC_KEY: preparation,
    PAYMENT_ACCEPTANCE_CHECKOUT_HMAC_KEY: encoded, PAYMENT_ACCEPTANCE_CHECKOUT_RPC_URL: url },
    parseContext: ctx => ctx, now: () => clock, request(dest, params) {
      assert.equal(dest, url); assert.equal(params.redirect, 'error');
      return transport(JSON.parse(params.body));
    } });
  const forUser = user => ({ namespace: STAGING_ENV, environment: { WX_APPID: APP_ID, WX_OPENID: user } });
  const command = (operation, input = {}, user = openid) => invoke({ action: 'acceptancePayment', command: { operation, input },
    openid: 'untrusted-event-owner', userInfo: { openId: 'untrusted' } }, forUser(user));
  const signed = (operation, input, overrides = {}, signingKey = key) => ({
    input, proof: protocol.sign({ operation, input, openid, now: clock, ...overrides }, signingKey) });
  return { env, db, providerCalls: () => providerCalls, base, transport, command, signed, preparation, legacy };
}

test('closed preflight shares verified identity with create but never enters financial operations', async t => {
  const f = await fixture(t);
  const before = JSON.stringify(f.db.dump());
  const config = await (await fetch(f.base + '/mqtt/payment/acceptance/config')).json();
  assert.equal(config.data.checkoutPreflight, true);
  assert.equal(config.data.enabled, false);
  assert.deepEqual(await f.command('preflight'), { code: 0, data: { verified: true } });
  assert.equal((await f.command('preflight', {}, 'different-user')).code, 'PAYMENT_IDENTITY_REQUIRED');
  assert.equal((await f.command('create', { idempotencyKey: 'synthetic-key' })).code, 'PAYMENT_DISABLED');
  assert.equal((await f.command('active')).code, 'PAYMENT_DISABLED');
  assert.equal((await f.command('create', { idempotencyKey: 'synthetic-key', amountFen: 1 })).code, 'PAYMENT_INVALID_INPUT');
  assert.equal((await f.transport({})).status, 401);
  assert.equal((await f.transport(f.signed('preflight', {}, { now: clock - 30000 }))).status, 401);
  assert.equal((await f.transport(f.signed('preflight', {}, {}, Buffer.from(f.legacy, 'base64')))).status, 401);
  assert.equal((await f.transport(f.signed('preflight', {}, {}, Buffer.from(f.preparation, 'base64')))).status, 401);
  const bound = f.signed('create', { idempotencyKey: 'synthetic-key' });
  assert.equal((await f.transport({ ...bound, input: { idempotencyKey: 'altered-key' } })).status, 401);
  assert.equal((await f.transport(f.signed('preflight', {}), PATH + '?create=true')).status, 401);
  assert.equal(f.providerCalls(), 0);
  assert.equal(JSON.stringify(f.db.dump()), before);
});

test('a pending registration and a disabled preflight both fail closed', async t => {
  const pending = await fixture(t, { status: 'pending' });
  assert.equal((await pending.command('preflight')).code, 'PAYMENT_IDENTITY_REQUIRED');
  const disabled = await fixture(t, { env: { PAYMENT_ACCEPTANCE_CHECKOUT_PREFLIGHT: 'false' } });
  assert.equal((await disabled.command('preflight')).code, 'PAYMENT_DISABLED');
  assert.equal((await (await fetch(disabled.base + '/mqtt/payment/acceptance/config')).json()).data.checkoutPreflight, false);
});

test('synthetic authorized ordering through the same guard is idempotent and recoverable', async t => {
  const f = await fixture(t, { env: { WECHAT_PAY_ENABLED: 'true', WECHAT_PAY_LIVE_APPROVED: 'true', WECHAT_PAY_RULES_VERSION: RULES_VERSION,
    PAYMENT_ACCEPTANCE_ENABLED: 'true', PAYMENT_ACCEPTANCE_OPENIDS: openid, PAYMENT_ACCEPTANCE_AUTHORIZATION_REF: 'fixture-authorized',
    PAYMENT_ACCEPTANCE_EXPIRES_AT: new Date(clock + 60000).toISOString() } });
  assert.equal((await f.command('preflight')).code, 'PAYMENT_DISABLED');
  assert.equal((await f.command('config')).data.enabled, true);
  assert.equal((await f.command('create', { idempotencyKey: 'same-fixture-key' }, 'different-user')).code, 'PAYMENT_IDENTITY_REQUIRED');
  assert.equal((await f.transport({}, '/mqtt/payment/acceptance/orders')).status, 401);
  const first = await f.command('create', { idempotencyKey: 'same-fixture-key' });
  assert.equal(first.code, 0);
  const again = await f.command('create', { idempotencyKey: 'same-fixture-key' });
  assert.equal(again.data.paymentId, first.data.paymentId);
  assert.equal((await f.command('active')).data.paymentId, first.data.paymentId);
  assert.equal((await f.command('read', { paymentId: first.data.paymentId })).data.paymentId, first.data.paymentId);
  f.env.PAYMENT_ACCEPTANCE_ENABLED = 'false';
  const draining = await f.command('config');
  assert.equal(draining.data.enabled, false);
  assert.equal(draining.data.recoveryEnabled, true);
  assert.equal((await f.command('create', { idempotencyKey: 'another-fixture-key' })).code, 'PAYMENT_ACCEPTANCE_DISABLED');
  assert.equal((await f.command('active')).data.paymentId, first.data.paymentId);
  assert.equal(Object.keys(f.db.dump().payment_orders).length, 1);
  assert.equal(f.db.dump().trips, undefined);
});
