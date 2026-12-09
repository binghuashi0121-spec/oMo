const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { createHandler } = require('../../omo-mini-program/cloudfunctions/paymentIdentity');

const env = 'omo-platform-staging-d5a30d0fd8f';
const appid = 'wx6443442c17eb3220';
const openid = 'openid-from-platform';
const url = 'https://payment-acceptance-staging-example-123.sh.run.tcloudbase.com/mqtt/payment/acceptance/identity-rpc';
const genericKey = Buffer.alloc(32, 1).toString('base64');
const rpcKey = Buffer.alloc(32, 2).toString('base64');
const now = Date.parse('2026-11-23T05:00:00Z');
const preparationRef = 'I' + 'ab'.repeat(14);
const prepared = { preparationRef, status: 'pending', expiresAt: '2026-11-23T05:20:00.000Z' };
const unavailable = 'PAYMENT_IDENTITY_UNAVAILABLE';
const retry = 'PAYMENT_IDENTITY_PREPARATION_RETRY';

function fixture({ settings, httpOk = true, body = { code: 0, data: prepared }, requestError, logRejection = () => {} } = {}) {
  const calls = [];
  const invoke = createHandler({
    settings: {
      PAYMENT_ENV_ID: env, PAYMENT_APP_ID: appid, PAYMENT_IDENTITY_HMAC_KEY: genericKey,
      PAYMENT_IDENTITY_PREPARATION_HMAC_KEY: rpcKey, PAYMENT_IDENTITY_PREPARATION_RPC_URL: url, ...settings
    },
    parseContext: invocation => invocation,
    logRejection,
    now: () => now,
    request: async (destination, options) => {
      calls.push({ destination, options });
      if (requestError) throw requestError;
      return { ok: httpOk, json: async () => body };
    }
  });
  const context = { namespace: env, environment: { WX_OPENID: openid, WX_APPID: appid } };
  return { invoke, calls, context };
}

function decode(proof, key) {
  assert.equal(typeof proof, 'string');
  const [payload, signature, extra] = proof.split('.');
  assert.equal(extra, undefined);
  assert.equal(Buffer.from(payload, 'base64url').toString('base64url'), payload);
  assert.equal(signature, createHmac('sha256', Buffer.from(key, 'base64')).update(payload).digest('base64url'));
  return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
}

test('preparation sends a short signed assertion to the fixed HTTPS endpoint and only returns the public view', async () => {
  const { invoke, calls, context } = fixture({ body: { code: 0, proof: 'private', data: { ...prepared, openid, key: 'private' } } });
  const sessionRef = 'identity-test/one';
  const result = await invoke({ action: 'prepareIdentity', sessionRef, userInfo: { openid: 'caller-supplied' } }, context);
  assert.deepEqual(result, { code: 0, data: prepared });
  assert.equal(calls.length, 1);
  const { destination, options } = calls[0];
  assert.equal(destination, url);
  assert.equal(options.method, 'POST');
  assert.equal(options.redirect, 'error');
  assert.ok(options.signal instanceof AbortSignal);
  assert.deepEqual(options.headers, { 'Content-Type': 'application/json' });
  const outbound = JSON.parse(options.body);
  assert.deepEqual(Object.keys(outbound), ['proof']);
  assert.deepEqual(decode(outbound.proof, rpcKey), {
    iss: 'omo-payment-preparation-v1', aud: 'payment-acceptance-staging', env, appid, openid,
    op: 'prepare', ref: sessionRef, iat: now / 1000, exp: now / 1000 + 30
  });
});

test('read is independently bound to the invocation user and the requested preparation reference', async () => {
  const { invoke, calls, context } = fixture({ settings: { PAYMENT_IDENTITY_HMAC_KEY: undefined } });
  assert.deepEqual(await invoke({ action: 'readIdentity', preparationRef }, context), { code: 0, data: prepared });
  const secondContext = { ...context, environment: { ...context.environment, WX_OPENID: 'another-platform-user' } };
  await invoke({ action: 'readIdentity', preparationRef }, secondContext);
  const first = decode(JSON.parse(calls[0].options.body).proof, rpcKey);
  const second = decode(JSON.parse(calls[1].options.body).proof, rpcKey);
  assert.equal(first.op, 'read');
  assert.equal(first.ref, preparationRef);
  assert.equal(first.openid, openid);
  assert.equal(second.openid, 'another-platform-user');
});

test('unsupported actions, conflicting references and unexpected invocation context fail before transport', async () => {
  const { invoke, calls, context } = fixture();
  const event = { action: 'prepareIdentity', sessionRef: 'identity-session' };
  for (const input of [
    { ...event, action: 'checkout' }, { ...event, action: '' }, { ...event, preparationRef }, { ...event, sessionRef: 'short' },
    { ...event, sessionRef: 'identity with spaces' }, { action: 'readIdentity', preparationRef: 'different' }
  ]) assert.equal((await invoke(input, context)).code, unavailable);
  for (const wrong of [
    undefined, { ...context, namespace: 'production' },
    { ...context, environment: { WX_APPID: appid } },
    { ...context, environment: { WX_APPID: 'wx-different', WX_OPENID: openid } },
    { ...context, environment: { WX_APPID: appid, WX_OPENID: 'invalid id' } }
  ]) assert.equal((await invoke({ ...event, userInfo: { openId: openid, appId: appid } }, wrong)).code, unavailable);
  const prod = fixture({ settings: { PAYMENT_ENV_ID: 'production' } });
  assert.equal((await prod.invoke(event, { ...context, namespace: 'production' })).code, unavailable);
  assert.equal(prod.calls.length, 0);
  assert.equal(calls.length, 0);
});

test('extra event metadata does not affect routing or signed identity and cannot replace context', async () => {
  const { invoke, calls, context } = fixture();
  const metadata = { openid: 'untrusted-user', url: 'https://untrusted.invalid', appid: 'wx-untrusted',
    env: 'production', op: 'read', ref: preparationRef, proof: 'untrusted-proof',
    userInfo: { openId: 'untrusted-user' }, platformMetadata: { arbitrary: true } };
  const sessionRef = 'identity-session';
  const event = { action: 'prepareIdentity', sessionRef, ...metadata };
  assert.equal((await invoke(event, undefined)).code, unavailable);
  assert.equal(calls.length, 0);
  assert.deepEqual(await invoke(event, context), { code: 0, data: prepared });
  const [call] = calls;
  assert.equal(call.destination, url);
  const body = JSON.parse(call.options.body);
  assert.deepEqual(Object.keys(body), ['proof']);
  const claims = decode(body.proof, rpcKey);
  assert.deepEqual({ openid: claims.openid, appid: claims.appid, env: claims.env, op: claims.op, ref: claims.ref },
    { openid, appid, env, op: 'prepare', ref: sessionRef });
  assert.deepEqual(await invoke({ action: 'readIdentity', preparationRef, ...metadata }, context), { code: 0, data: prepared });
  const read = decode(JSON.parse(calls[1].options.body).proof, rpcKey);
  assert.equal(read.op, 'read');
  assert.equal(read.ref, preparationRef);
});

test('noncanonical credentials, reused generic keys and destination variants fail closed', async () => {
  const event = { action: 'prepareIdentity', sessionRef: 'identity-session' };
  const badKeys = [undefined, genericKey, rpcKey.replace(/=$/, ''), Buffer.alloc(31).toString('base64')];
  const badUrls = [
    undefined, url.replace('https:', 'http:'), url.replace('.com/', '.com:443/'),
    url.replace('https://', 'https://other@'), url.replace('.sh.run.', '.sh.run.other.'),
    url.replace('payment-acceptance-staging-', 'payment-other-staging-'),
    url.replace('/identity-rpc', '/identity-preparations'), url + '?test=1', url + '#x'
  ];
  for (const settings of [
    ...badKeys.map(value => ({ PAYMENT_IDENTITY_PREPARATION_HMAC_KEY: value })),
    ...badUrls.map(value => ({ PAYMENT_IDENTITY_PREPARATION_RPC_URL: value }))
  ]) {
    const { invoke, calls, context } = fixture({ settings });
    assert.equal((await invoke(event, context)).code, unavailable);
    assert.equal(calls.length, 0);
  }
});

test('staging preparation logs only fixed rejection stages without changing responses', async () => {
  const reasons = [];
  const { invoke, calls, context } = fixture({ logRejection: (...args) => reasons.push(args) });
  const event = { action: 'prepareIdentity', sessionRef: 'identity-test/diagnostic' };
  assert.equal((await invoke({ ...event, preparationRef, unexpected_data: 'private-value' }, context)).code, unavailable);
  assert.equal((await invoke(event, { ...context, environment: { ...context.environment, WX_OPENID: 'invalid id' } })).code, unavailable);
  assert.equal((await invoke({ ...event, sessionRef: 'bad ref' }, context)).code, unavailable);
  assert.equal((await invoke({}, undefined)).code, unavailable);
  assert.deepEqual(reasons, [['event_reference'], ['context_account_format'], ['event_reference']]);
  assert.equal(calls.length, 0);
  const outside = fixture({ settings: { PAYMENT_ENV_ID: 'other-env' }, logRejection: reason => reasons.push(reason) });
  assert.equal((await outside.invoke(event, context)).code, unavailable);
  assert.equal(reasons.length, 3);
  const brokenLogger = fixture({ logRejection() { throw Error('logging failed'); } });
  assert.equal((await brokenLogger.invoke({ ...event, sessionRef: 'bad ref' }, brokenLogger.context)).code, unavailable);
});

test('backend error text, invalid views and transport details are suppressed', async () => {
  const event = { action: 'readIdentity', preparationRef };
  for (const options of [
    { requestError: new Error('secret transport detail') },
    { body: { code: '__proto__', msg: 'secret backend detail' } },
    { httpOk: false, body: { code: 0, data: prepared } },
    { body: { code: 0, data: { ...prepared, status: 'unsafe' } } },
    { body: { code: 0, data: { ...prepared, expiresAt: 'bad date' } } },
    { body: { code: 0, data: { ...prepared, preparationRef: 'I' + 'a'.repeat(28) } } }
  ]) {
    const { invoke, context } = fixture(options);
    assert.deepEqual(await invoke(event, context), { code: retry, msg: '身份准备状态暂未确认，请稍后重试' });
  }
  const { invoke, context } = fixture({
    httpOk: false, body: { code: 'PAYMENT_IDENTITY_PREPARATION_NOT_FOUND', msg: 'secret backend detail' }
  });
  assert.deepEqual(await invoke(event, context), { code: 'PAYMENT_IDENTITY_PREPARATION_NOT_FOUND', msg: '身份准备记录不存在' });
});

test('legacy no-action token issuance still works without preparation configuration', async () => {
  const { invoke, calls, context } = fixture({ settings: {
    PAYMENT_IDENTITY_PREPARATION_HMAC_KEY: undefined, PAYMENT_IDENTITY_PREPARATION_RPC_URL: undefined
  } });
  for (const event of [undefined, {}, { openid: 'caller-supplied' }]) {
    const result = await invoke(event, context);
    assert.equal(result.code, 0);
    const signed = decode(result.data.token, genericKey);
    assert.match(signed.nonce, /^[a-f0-9]{32}$/);
    assert.equal(signed.openid, openid);
    assert.equal(signed.issuer, 'omo-payment-identity-v1');
    assert.equal(signed.exp - signed.iat, 300);
    assert.equal(result.data.expiresAt, signed.exp * 1000);
  }
  assert.equal(calls.length, 0);
});
