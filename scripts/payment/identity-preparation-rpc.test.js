const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createHmac, randomBytes } = require('node:crypto');
const test = require('node:test');
const { createServer } = require('../../deploy/payment/internal-service/server');
const { createHandler } = require('../../omo-mini-program/cloudfunctions/paymentIdentity');
const { PATH } = require('../../deploy/payment/internal-service/identity-preparation-rpc');
const { STAGING_ENV, APP_ID } = require('../../omo-mqtt-bridge/paymentIdentityPreparation');
const { memoryDatabase } = require('../../omo-mqtt-bridge/test/payment-memory');

const clock = Date.parse('2026-11-23T04:00:00Z');
const sessionRef = 'identity/fixture-20261123';
const owner = 'synthetic-fixture-owner';
const key = randomBytes(32);
const otherKey = randomBytes(32);
const setup = 'PAYMENT_ACCEPTANCE_IDENTITY_SETUP_';
const rpcSwitch = 'PAYMENT_IDENTITY_PREPARATION_RPC_ENABLED';
const funds = ['WECHAT_PAY_ENABLED', 'WECHAT_PAY_LIVE_APPROVED', 'WECHAT_PAY_ACCEPT_NEW_ORDERS', 'PAYMENT_ACCEPTANCE_ENABLED'];
function environment(changes = {}) {
  return { TCB_ENV: STAGING_ENV, WECHAT_APP_ID: APP_ID,
    ...Object.fromEntries(funds.map(name => [name, 'false'])),
    [rpcSwitch]: 'true', PAYMENT_IDENTITY_PREPARATION_HMAC_KEY: key.toString('base64'),
    [setup + 'ENABLED']: 'true', [setup + 'EXPIRES_AT']: new Date(clock + 60000).toISOString(),
    [setup + 'SESSION_REF']: sessionRef, ...changes };
}
function sign(payload, signingKey = key) {
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return encoded + '.' + createHmac('sha256', signingKey).update(encoded).digest('base64url');
}

async function fixture(t, changes = {}) {
  const env = environment(changes);
  const db = memoryDatabase();
  const accessed = [];
  const guard = (collection, owner) => {
    accessed.push(collection);
    assert.equal(collection, 'payment_customer_locks');
    return owner.collection(collection);
  };
  const scoped = {
    collection(name) { return guard(name, db); },
    runTransaction(fn) { return db.runTransaction(tx => fn({ collection(name) { return guard(name, tx); } })); }
  };
  let now = clock;
  const server = createServer({ env, db: scoped, now: () => now, provider: { enabled: false,
    createJsapi: () => assert.fail('unexpected checkout'), requestRefund: () => assert.fail('unexpected refund')
  } }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  async function request(path, options) {
    const response = await fetch(base + path, options);
    return { status: response.status, json: await response.json() };
  }
  const call = (proof, { body = { proof }, path = PATH, headers = {} } = {}) => request(path,
    { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  function claim(changes = {}, signingKey = key) {
    const iat = Math.floor(now / 1000);
    return sign({ iss: 'omo-payment-preparation-v1', aud: 'payment-acceptance-staging', env: STAGING_ENV, appid: APP_ID,
      openid: owner, op: 'prepare', ref: sessionRef, iat, exp: iat + 30, ...changes }, signingKey);
  }
  return { access: accessed, db, advance: ms => { now += ms; }, call, claim, request };
}

test('staging function proof is sufficient for identity only, retries share one record and owners can restore after expiry', async t => {
  const f = await fixture(t);
  const { json: config } = await f.request('/mqtt/payment/acceptance/config');
  assert.equal(config.data.enabled, false);
  assert.equal(config.data.identityPreparation.enabled, true);
  const proof = f.claim();
  const responses = await Promise.all(Array.from({ length: 5 }, () => f.call(proof)));
  assert.ok(responses.every(r => r.status === 200));
  const view = responses[0].json.data;
  assert.deepEqual(Object.keys(view).sort(), ['expiresAt', 'preparationRef', 'status']);
  assert.match(view.preparationRef, /^I[a-f0-9]{28}$/);
  assert.ok(responses.every(r => r.json.data.preparationRef === view.preparationRef));
  assert.equal(Object.keys(f.db.dump().payment_customer_locks).length, 1);
  assert.deepEqual(Object.keys(f.db.dump()), ['payment_customer_locks']);
  assert.equal((await f.call(f.claim({ op: 'read', ref: view.preparationRef, openid: 'another-synthetic-account' }))).status, 404);
  f.advance(61000);
  assert.equal((await f.call(proof)).status, 401);
  assert.equal((await f.call(f.claim())).status, 409);
  const restored = await f.call(f.claim({ op: 'read', ref: view.preparationRef }));
  assert.equal(restored.status, 200);
  assert.equal(restored.json.data.preparationRef, view.preparationRef);
  assert.equal(restored.json.data.status, 'expired');
  assert.ok(f.access.length > 0);
});

test('RPC cannot use client identity headers, generic tokens, altered claims, or a proof for another action', async t => {
  const f = await fixture(t, { PAYMENT_IDENTITY_HMAC_KEY: otherKey.toString('base64') });
  const ordinaryToken = sign({ issuer: 'omo-payment-identity-v1', openid: owner, env: STAGING_ENV, appid: APP_ID,
    iat: clock / 1000, exp: clock / 1000 + 300 }, otherKey);
  const headers = { 'x-omo-payment-token': ordinaryToken, 'x-wx-openid': owner, 'x-wx-env': STAGING_ENV, 'x-wx-appid': APP_ID, 'x-wx-source': 'other' };
  for (const [proof, options] of [
    ['', { headers }], [ordinaryToken, { headers }], [f.claim({}, otherKey), {}],
    [f.claim({ env: 'production' }), {}], [f.claim({ appid: 'wx0000000000000000' }), {}],
    [f.claim({ aud: 'another-service' }), {}], [f.claim({ op: 'refund' }), {}],
    [f.claim({ exp: clock / 1000 + 3600 }), {}], [f.claim({ iat: clock / 1000 + 10, exp: clock / 1000 + 40 }), {}],
    [f.claim({ caller: 'extra-claim' }), {}], [f.claim(), { path: PATH + '?op=prepare' }],
    [f.claim(), { body: { proof: f.claim({ op: 'read', ref: 'Ia' + 'a'.repeat(27) }), op: 'prepare' } }]
  ]) {
    const result = await f.call(proof, options);
    assert.equal(result.status, 401);
    assert.deepEqual(result.json, { code: 'PAYMENT_IDENTITY_REQUIRED', msg: '支付身份未确认' });
  }
  assert.equal((await f.call(f.claim({ ref: 'identity/other-session' }))).status, 409);
  assert.equal((await f.call(f.claim(), { path: '/mqtt/payment/acceptance/orders' })).status, 503);
  assert.equal((await f.call(f.claim(), { path: '/mqtt/payment/notify/payment' })).status, 503);
  assert.deepEqual(f.db.dump(), {});
});

test('RPC stays closed by default and when diagnostics or any financial switch is not explicitly off', async t => {
  for (const changes of [{ [rpcSwitch]: 'false' }, { [setup+'SOURCE_DETAIL']: 'true' },
    { [setup+'DIAGNOSTICS']: 'true' }, ...funds.map(name => ({ [name]: undefined }))]) {
    const f = await fixture(t, changes);
    assert.equal((await f.call(f.claim())).status, 503);
    assert.deepEqual(f.db.dump(), {});
  }
  assert.throws(() => createServer({ db: memoryDatabase(), env: environment({ PAYMENT_IDENTITY_HMAC_KEY: key.toString('base64') }) }),
    /dedicated credentials/);
});

test('the actual cloud function and isolated service agree on the wire contract without a source header', async t => {
  const f = await fixture(t);
  const remote = 'https://payment-acceptance-staging-fixture.sh.run.tcloudbase.com' + PATH;
  const invoke = createHandler({
    settings: { PAYMENT_ENV_ID: STAGING_ENV, PAYMENT_APP_ID: APP_ID,
      PAYMENT_IDENTITY_PREPARATION_HMAC_KEY: key.toString('base64'), PAYMENT_IDENTITY_PREPARATION_RPC_URL: remote },
    now: () => clock, parseContext: context => context,
    request: async (url, options) => {
      assert.equal(url, remote);
      assert.equal(options.redirect, 'error');
      const { status, json } = await f.request(PATH, options);
      return { ok: status === 200, json: async () => json };
    }
  });
  const context = { namespace: STAGING_ENV, environment: { WX_APPID: APP_ID, WX_OPENID: owner } };
  const result = await invoke({ action: 'prepareIdentity', sessionRef }, context);
  assert.equal(result.code, 0);
  assert.deepEqual(Object.keys(result.data).sort(), ['expiresAt', 'preparationRef', 'status']);
  const restored = await invoke({ action: 'readIdentity', preparationRef: result.data.preparationRef }, context);
  assert.deepEqual(restored, result);
  assert.deepEqual(Object.keys(f.db.dump()), ['payment_customer_locks']);
});
