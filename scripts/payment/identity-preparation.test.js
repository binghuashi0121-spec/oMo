const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createHmac, randomBytes } = require('node:crypto');
const { createRequire } = require('node:module');
const test = require('node:test');
const { createServer, startServer } = require('../../deploy/payment/internal-service/server');
const { createIdentityPreparationService, STAGING_ENV, APP_ID, KIND, MAX_WINDOW_MS } = require('../../omo-mqtt-bridge/paymentIdentityPreparation');
const { restrictPaymentDatabase } = require('../../deploy/payment/internal-service/runtime-database');
const { memoryDatabase } = require('../../omo-mqtt-bridge/test/payment-memory');
const { RULES_VERSION } = require('../../omo-mqtt-bridge/paymentService');

const START = Date.parse('2026-11-17T06:00:00Z');
function fixture(overrides = {}) {
  const key = randomBytes(32);
  const env = {
    TCB_ENV: STAGING_ENV, WECHAT_APP_ID: APP_ID,
    PAYMENT_IDENTITY_HMAC_KEY: key.toString('base64'),
    WECHAT_PAY_ENABLED: 'false', WECHAT_PAY_LIVE_APPROVED: 'false',
    WECHAT_PAY_ACCEPT_NEW_ORDERS: 'false', PAYMENT_ACCEPTANCE_ENABLED: 'false',
    PAYMENT_ACCEPTANCE_IDENTITY_SETUP_ENABLED: 'true',
    PAYMENT_ACCEPTANCE_IDENTITY_SETUP_SESSION_REF: 'identity/20261117',
    PAYMENT_ACCEPTANCE_IDENTITY_SETUP_EXPIRES_AT: new Date(START + MAX_WINDOW_MS).toISOString(),
    ...overrides
  };
  let clock = START;
  const db = memoryDatabase();
  return { env, key, db, now: () => clock, advance(value) { clock += value; } };
}

function headers(f, openid = 'synthetic-payer', claims = {}) {
  const iat = Math.floor(f.now() / 1000);
  const payload = Buffer.from(JSON.stringify({ issuer: 'omo-payment-identity-v1', appid: APP_ID,
    env: STAGING_ENV, openid, iat, exp: iat + 300, ...claims })).toString('base64url');
  return { 'Content-Type': 'application/json', 'x-wx-openid': openid, 'x-wx-appid': APP_ID,
    'x-wx-env': STAGING_ENV, 'x-wx-source': 'wx_client', 'x-omo-acceptance-version': '2',
    'x-omo-payment-token': `${payload}.${createHmac('sha256', f.key).update(payload).digest('base64url')}` };
}

async function httpFixture(t, f, db = f.db, provider = { enabled: false,
  createJsapi() { assert.fail('unexpected WeChat checkout'); }, requestRefund() { assert.fail('unexpected WeChat refund'); } }) {
  const previous = { TCB_ENV: process.env.TCB_ENV, WECHAT_APP_ID: process.env.WECHAT_APP_ID };
  Object.assign(process.env, { TCB_ENV: STAGING_ENV, WECHAT_APP_ID: APP_ID });
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const server = createServer({ env: f.env, db, provider, now: f.now }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/mqtt/payment/acceptance`;
  return async function request(route, { method = 'GET', body, identity = headers(f) } = {}) {
    const result = await fetch(base + route, { method, headers: identity,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: result.status, body: await result.json() };
  };
}

test('identity setup is opt-in, staging-only and never becomes active from an initially invalid future window', () => {
  for (const overrides of [
    { PAYMENT_ACCEPTANCE_IDENTITY_SETUP_ENABLED: 'false' },
    { TCB_ENV: 'production' }, { WECHAT_APP_ID: 'wx0000000000000000' },
    { PAYMENT_ACCEPTANCE_IDENTITY_SETUP_SESSION_REF: '' },
    { PAYMENT_ACCEPTANCE_IDENTITY_SETUP_EXPIRES_AT: new Date(START).toISOString() },
    { PAYMENT_ACCEPTANCE_IDENTITY_SETUP_EXPIRES_AT: new Date(START + MAX_WINDOW_MS + 1).toISOString() }
  ]) {
    const f = fixture(overrides);
    const service = createIdentityPreparationService({ ...f, identityReady: true });
    assert.equal(service.config().enabled, false);
    f.advance(1000);
    assert.equal(service.config().enabled, false);
  }
  const f = fixture();
  assert.equal(createIdentityPreparationService({ ...f, identityReady: false }).config().enabled, false);
  assert.equal(createIdentityPreparationService({ ...f, db: undefined, identityReady: true }).config().enabled, false);
});

test('identity preparation requires each financial switch to be explicitly false before any database write', async () => {
  for (const name of ['WECHAT_PAY_ENABLED', 'WECHAT_PAY_LIVE_APPROVED', 'WECHAT_PAY_ACCEPT_NEW_ORDERS', 'PAYMENT_ACCEPTANCE_ENABLED']) {
    for (const value of ['true', undefined, false]) {
      const f = fixture({ [name]: value });
      const service = createIdentityPreparationService({ ...f, identityReady: true });
      assert.equal(service.config().enabled, false);
      await assert.rejects(service.prepare('synthetic-payer', { sessionRef: f.env.PAYMENT_ACCEPTANCE_IDENTITY_SETUP_SESSION_REF }),
        { code: 'PAYMENT_IDENTITY_PREPARATION_DISABLED' });
      assert.deepEqual(f.db.dump(), {});
    }
  }
});

test('closed service accepts concurrent signed identity preparation without accessing vehicles, trips or payment records', async t => {
  const f = fixture();
  const accessed = [];
  const guarded = {
    command: f.db.command,
    collection(name) { accessed.push(name); assert.equal(name, 'payment_customer_locks'); return f.db.collection(name); },
    runTransaction(callback) {
      return f.db.runTransaction(transaction => callback({ collection(name) {
        accessed.push(name); assert.equal(name, 'payment_customer_locks'); return transaction.collection(name);
      } }));
    }
  };
  const request = await httpFixture(t, f, guarded);
  const config = await request('/config', { identity: {} });
  assert.equal(config.status, 200);
  assert.equal(config.body.data.enabled, false);
  assert.deepEqual(config.body.data.identityPreparation, { enabled: true,
    sessionRef: f.env.PAYMENT_ACCEPTANCE_IDENTITY_SETUP_SESSION_REF, expiresAt: f.env.PAYMENT_ACCEPTANCE_IDENTITY_SETUP_EXPIRES_AT });
  const input = { method: 'POST', body: { sessionRef: f.env.PAYMENT_ACCEPTANCE_IDENTITY_SETUP_SESSION_REF } };
  const results = await Promise.all(Array.from({ length: 8 }, () => request('/identity-preparations', input)));
  assert.ok(results.every(result => result.status === 200));
  const data = results[0].body.data;
  assert.match(data.preparationRef, /^I[a-f0-9]{28}$/);
  assert.deepEqual(Object.keys(data).sort(), ['expiresAt', 'preparationRef', 'status']);
  assert.equal(data.status, 'pending');
  assert.ok(results.every(result => result.body.data.preparationRef === data.preparationRef));
  const records = Object.values(f.db.dump().payment_customer_locks);
  assert.equal(records.length, 1);
  assert.equal(records[0].kind, KIND);
  assert.equal(records[0].openid, 'synthetic-payer');
  assert.equal(records[0].paymentId, undefined);
  assert.ok(accessed.every(name => name === 'payment_customer_locks'));
  const checkout = await request('/orders', { method: 'POST', body: { idempotencyKey: 'should-remain-disabled' } });
  assert.equal(checkout.status, 503);
  assert.equal(checkout.body.code, 'PAYMENT_DISABLED');
});

test('identity HTTP routes reject forged, expired and mismatched identities and client OpenID injection', async t => {
  const f = fixture();
  const request = await httpFixture(t, f);
  const body = { sessionRef: f.env.PAYMENT_ACCEPTANCE_IDENTITY_SETUP_SESSION_REF };
  const valid = headers(f);
  for (const identity of [
    {}, { ...valid, 'x-omo-payment-token': 'forged.signature' },
    { ...valid, 'x-wx-openid': 'another-payer' },
    { ...valid, 'x-wx-appid': 'wx0000000000000000' },
    { ...valid, 'x-wx-env': 'production' },
    headers(f, 'synthetic-payer', { appid: 'wx0000000000000000' }),
    headers(f, 'synthetic-payer', { iat: f.now() / 1000 - 600, exp: f.now() / 1000 - 300 })
  ]) {
    assert.equal((await request('/identity-preparations', { method: 'POST', body, identity })).status, 401);
  }
  for (const input of [{ ...body, openid: 'another-payer' }, { sessionRef: 'other-window' }, []]) {
    assert.equal((await request('/identity-preparations', { method: 'POST', body: input })).status, 409);
  }
  assert.deepEqual(f.db.dump(), {});
});

test('the config extension preserves payment authentication and closes identity enrollment when financial processing is enabled', async t => {
  const f = fixture({ WECHAT_PAY_ENABLED: 'true', WECHAT_PAY_LIVE_APPROVED: 'true',
    WECHAT_PAY_RULES_VERSION: RULES_VERSION, PAYMENT_ACCEPTANCE_ENABLED: 'true',
    PAYMENT_ACCEPTANCE_AMOUNT_FEN: '100', PAYMENT_ACCEPTANCE_OPENIDS: 'synthetic-payer',
    PAYMENT_ACCEPTANCE_AUTHORIZATION_REF: 'acceptance/test-window',
    PAYMENT_ACCEPTANCE_EXPIRES_AT: new Date(START + 60 * 60 * 1000).toISOString() });
  const request = await httpFixture(t, f, f.db, { enabled: true, appId: APP_ID });
  assert.equal((await request('/config', { identity: {} })).status, 401);
  const config = await request('/config');
  assert.equal(config.status, 200);
  assert.equal(config.body.data.enabled, true);
  assert.deepEqual(config.body.data.identityPreparation, { enabled: false });
  const enrollment = await request('/identity-preparations', { method: 'POST',
    body: { sessionRef: f.env.PAYMENT_ACCEPTANCE_IDENTITY_SETUP_SESSION_REF } });
  assert.equal(enrollment.status, 409);
  assert.equal(enrollment.body.code, 'PAYMENT_IDENTITY_PREPARATION_DISABLED');
  assert.deepEqual(f.db.dump(), {});
});

test('opt-in enrollment diagnostics distinguish dropped headers without exposing request values or enabling identity writes', async t => {
  const f = fixture({ PAYMENT_ACCEPTANCE_IDENTITY_SETUP_DIAGNOSTICS: 'true' });
  const request = await httpFixture(t, f);
  const body = { sessionRef: f.env.PAYMENT_ACCEPTANCE_IDENTITY_SETUP_SESSION_REF };
  const signed = headers(f);
  const { 'x-omo-payment-token': token, ...withoutToken } = signed;
  const { 'x-wx-env': environment, 'x-wx-appid': app, ...withoutPlatform } = signed;
  const denied = '支付身份未确认，请从小程序重新操作';
  for (const [identity, suffix] of [
    [withoutToken, 'ID-T0'],
    [{ ...withoutPlatform, 'x-wx-source': 'synthetic-private-source' }, 'ID-E0-A0-S1'],
    [{ ...signed, 'x-wx-openid': 'synthetic-private-other-user' }, 'ID-M1'],
    [{ ...signed, 'x-omo-payment-token': 'synthetic-private-invalid-token' }, 'ID-T1']
  ]) {
    const response = await request('/identity-preparations', { method: 'POST', body, identity });
    assert.deepEqual(response, { status: 401, body: { code: 'PAYMENT_IDENTITY_REQUIRED', msg: `${denied}（定位码 ${suffix}）` } });
  }
  const read = await request('/identity-preparations/I' + '0'.repeat(28), { identity: withoutToken });
  assert.equal(read.body.msg, denied);
  f.env.WECHAT_PAY_LIVE_APPROVED = 'true';
  assert.equal((await request('/identity-preparations', { method: 'POST', body, identity: withoutToken })).body.msg, denied);
  f.env.WECHAT_PAY_LIVE_APPROVED = 'false';
  f.advance(MAX_WINDOW_MS + 1);
  assert.equal((await request('/identity-preparations', { method: 'POST', body, identity: withoutToken })).body.msg, denied);
  assert.deepEqual(f.db.dump(), {});
});

test('source diagnosis classifies the real-device candidate only for a matching signed caller and still rejects enrollment', async t => {
  const f = fixture({ PAYMENT_ACCEPTANCE_IDENTITY_SETUP_DIAGNOSTICS: 'true' });
  const request = await httpFixture(t, f);
  const body = { sessionRef: f.env.PAYMENT_ACCEPTANCE_IDENTITY_SETUP_SESSION_REF };
  const signed = headers(f);
  for (const [source, override, code] of [
    ['wx_wx_client', {}, 'ID-S2'],
    ['unrecognized-source', {}, 'ID-S3'],
    ['wx_wx_client, wx_client', {}, 'ID-S4'],
    ['unrecognized/source', {}, 'ID-S5'],
    ['wx_wx_client', { 'x-wx-openid': 'another-payer' }, 'ID-S1'],
    ['wx_wx_client', { 'x-wx-appid': 'wx0000000000000000' }, 'ID-A1-S1'],
    ['wx_wx_client', { 'x-wx-env': 'wrong-environment' }, 'ID-E1-S1'],
    ['wx_wx_client', { 'x-omo-payment-token': 'invalid-token' }, 'ID-T1-S1']
  ]) {
    const response = await request('/identity-preparations', {
      method: 'POST', body, identity: { ...signed, 'x-wx-source': source, ...override }
    });
    assert.deepEqual(response, { status: 401, body: {
      code: 'PAYMENT_IDENTITY_REQUIRED', msg: `支付身份未确认，请从小程序重新操作（定位码 ${code}）`
    } });
  }
  f.env.PAYMENT_ACCEPTANCE_IDENTITY_SETUP_DIAGNOSTICS = 'false';
  const response = await request('/identity-preparations', {
    method: 'POST', body, identity: { ...signed, 'x-wx-source': 'wx_wx_client' }
  });
  assert.deepEqual(response, { status: 401, body: { code: 'PAYMENT_IDENTITY_REQUIRED', msg: '支付身份未确认，请从小程序重新操作' } });
  assert.deepEqual(f.db.dump(), {});
});

test('source detail is limited to the signed caller in the matching window and never enrolls an identity', async t => {
  const f = fixture({ PAYMENT_ACCEPTANCE_IDENTITY_SETUP_DIAGNOSTICS: 'true', PAYMENT_ACCEPTANCE_IDENTITY_SETUP_SOURCE_DETAIL: 'true' });
  const request = await httpFixture(t, f);
  const body = { sessionRef: f.env.PAYMENT_ACCEPTANCE_IDENTITY_SETUP_SESSION_REF };
  const caller = headers(f);
  const source = 'synthetic-source-for-diagnosis';
  const diagnosticHeaders = { ...caller, 'x-wx-source': source };
  const post = (identity = diagnosticHeaders, input = body) => request('/identity-preparations', { method: 'POST', body: input, identity });
  for (const [sourceValue, code] of [[source, 'ID-S3'], ['wx_client', 'ID-C1']]) {
    const response = await post({ ...caller, 'x-wx-source': sourceValue });
    assert.equal(response.status, 401);
    assert.equal(response.body.msg, `支付身份未确认，请从小程序重新操作（定位码 ${code}；来源标记 ${sourceValue}）`);
  }
  for (const response of [
    await post({ ...diagnosticHeaders, 'x-omo-payment-token': 'bad-signature' }),
    await post({ ...diagnosticHeaders, 'x-wx-openid': 'other-caller' }),
    await post({ ...diagnosticHeaders, 'x-wx-source': caller['x-wx-openid'] }),
    await post({ ...diagnosticHeaders, 'x-wx-source': `${source}, wx_client` }),
    await post(diagnosticHeaders, { sessionRef: 'different-window' }),
    await post(diagnosticHeaders, { ...body, extra: true }),
    await request('/identity-preparations/I' + '0'.repeat(28), { identity: diagnosticHeaders })
  ]) {
    assert.equal(response.status, 401);
    assert.doesNotMatch(response.body.msg, /来源标记/);
  }
  f.env.PAYMENT_ACCEPTANCE_IDENTITY_SETUP_DIAGNOSTICS = 'false';
  assert.doesNotMatch((await post()).body.msg, /定位码|来源标记/);
  f.env.PAYMENT_ACCEPTANCE_IDENTITY_SETUP_DIAGNOSTICS = 'true';
  f.advance(MAX_WINDOW_MS + 1);
  assert.doesNotMatch((await post()).body.msg, /定位码|来源标记/);
  assert.deepEqual(f.db.dump(), {});
});

test('owner queries restore the same preparation, conceal other owners and work after the preparation window closes', async t => {
  const f = fixture();
  const request = await httpFixture(t, f);
  const created = await request('/identity-preparations', { method: 'POST', body: { sessionRef: f.env.PAYMENT_ACCEPTANCE_IDENTITY_SETUP_SESSION_REF } });
  const id = created.body.data.preparationRef;
  assert.equal((await request(`/identity-preparations/${id}`)).body.data.preparationRef, id);
  const foreign = await request(`/identity-preparations/${id}`, { identity: headers(f, 'another-payer') });
  const missing = await request('/identity-preparations/I' + '0'.repeat(28));
  assert.equal(foreign.status, 404);
  assert.deepEqual(foreign, missing);
  f.advance(MAX_WINDOW_MS + 1);
  assert.equal((await request('/config', { identity: {} })).body.data.identityPreparation.enabled, false);
  assert.equal((await request(`/identity-preparations/${id}`)).body.data.status, 'expired');
  assert.equal((await request('/identity-preparations', { method: 'POST', body: { sessionRef: f.env.PAYMENT_ACCEPTANCE_IDENTITY_SETUP_SESSION_REF } })).status, 409);
  f.env.PAYMENT_ACCEPTANCE_IDENTITY_SETUP_ENABLED = 'false';
  await f.db.collection('payment_customer_locks').doc(id).update({ status: 'confirmed', confirmedAt: new Date(f.now()),
    operatorRef: 'operator/test', evidenceRef: 'evidence/test' });
  assert.equal((await request(`/identity-preparations/${id}`)).body.data.status, 'confirmed');
});

test('reusing a session with another expiry rejects policy replacement and leaves the original record intact', async () => {
  const f = fixture();
  const first = createIdentityPreparationService({ ...f, identityReady: true });
  const input = { sessionRef: f.env.PAYMENT_ACCEPTANCE_IDENTITY_SETUP_SESSION_REF };
  const original = await first.prepare('synthetic-payer', input);
  const changed = createIdentityPreparationService({ ...f, env: { ...f.env,
    PAYMENT_ACCEPTANCE_IDENTITY_SETUP_EXPIRES_AT: new Date(START + 10000).toISOString() }, identityReady: true });
  await assert.rejects(changed.prepare('synthetic-payer', input), { code: 'PAYMENT_IDENTITY_PREPARATION_CONFLICT' });
  assert.equal((await first.owned('synthetic-payer', original.preparationRef)).expiresAt, original.expiresAt);
});

test('database failures use a fixed safe HTTP error and do not expose the original exception', async t => {
  const f = fixture();
  const request = await httpFixture(t, f, { command: {}, runTransaction() { throw new Error('synthetic-private-database-value'); } });
  const result = await request('/identity-preparations', { method: 'POST', body: { sessionRef: f.env.PAYMENT_ACCEPTANCE_IDENTITY_SETUP_SESSION_REF } });
  assert.equal(result.status, 503);
  assert.equal(result.body.code, 'PAYMENT_IDENTITY_PREPARATION_RETRY');
  assert.doesNotMatch(JSON.stringify(result.body), /synthetic-private|openid|token/);
});

test('an SDK error result cannot be mistaken for a missing identity record', async () => {
  const f = fixture();
  let writes = 0;
  const db = { collection() { return { doc() { return {
    async get() { return { code: 'DATABASE_UNAVAILABLE', error: 'synthetic-private-error' }; },
    async set() { writes += 1; }
  }; } }; }, runTransaction(callback) { return callback(db); } };
  const service = createIdentityPreparationService({ ...f, db, identityReady: true });
  await assert.rejects(service.prepare('synthetic-payer', { sessionRef: f.env.PAYMENT_ACCEPTANCE_IDENTITY_SETUP_SESSION_REF }),
    /PAYMENT_IDENTITY_PREPARATION_DATABASE_READ_FAILED/);
  assert.equal(writes, 0);
});

test('identity preparation supports the installed SDK transaction adapter and the five-collection guard', async () => {
  const f = fixture();
  const serviceRequire = createRequire(require.resolve('../../deploy/payment/internal-service/package.json'));
  const db = restrictPaymentDatabase(memoryDatabase({}, true, serviceRequire));
  const service = createIdentityPreparationService({ ...f, db, identityReady: true });
  const input = { sessionRef: f.env.PAYMENT_ACCEPTANCE_IDENTITY_SETUP_SESSION_REF };
  const created = await service.prepare('synthetic-payer', input);
  assert.deepEqual(await service.prepare('synthetic-payer', input), created);
  assert.equal((await service.owned('synthetic-payer', created.preparationRef)).status, 'pending');
});

test('a cold start can restore existing identity records with setup and database preflight both disabled', async t => {
  const f = fixture();
  const preparation = createIdentityPreparationService({ ...f, identityReady: true });
  const created = await preparation.prepare('synthetic-payer', { sessionRef: f.env.PAYMENT_ACCEPTANCE_IDENTITY_SETUP_SESSION_REF });
  const previous = { TCB_ENV: process.env.TCB_ENV, WECHAT_APP_ID: process.env.WECHAT_APP_ID };
  Object.assign(process.env, { TCB_ENV: STAGING_ENV, WECHAT_APP_ID: APP_ID });
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const sdk = require('../../deploy/payment/internal-service/node_modules/@cloudbase/node-sdk');
  let initialized = false;
  t.mock.method(sdk, 'init', config => {
    assert.equal(config.secretId, 'synthetic-id');
    initialized = true;
    return { database: () => f.db };
  });
  const server = startServer({ ...f.env, PORT: '0', PAYMENT_ACCEPTANCE_IDENTITY_SETUP_ENABLED: 'false',
    PAYMENT_DATABASE_PREFLIGHT: 'false', PAYMENT_DATABASE_CREDENTIALS_B64:
      Buffer.from(JSON.stringify({ secretId: 'synthetic-id', secretKey: 'synthetic-key' })).toString('base64') });
  t.after(() => server.close());
  await once(server, 'listening');
  // The persisted fixture used a fixed clock; the real-clock process must still be able to read its expired record.
  const live = { ...f, now: Date.now };
  const result = await fetch(`http://127.0.0.1:${server.address().port}/mqtt/payment/acceptance/identity-preparations/${created.preparationRef}`,
    { headers: headers(live) });
  assert.equal(initialized, true);
  assert.equal(result.status, 200);
  assert.equal((await result.json()).data.preparationRef, created.preparationRef);
});
