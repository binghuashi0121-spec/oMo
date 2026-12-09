'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHandler } = require('../../omo-mini-program/cloudfunctions/paymentIdentity');

const envId = 'omo-platform-staging-d5a30d0fd8f';
const appId = 'wx6443442c17eb3220';
const openid = 'synthetic-wechat-user';
const sessionRef = 'identity-test-session';
const verified = { WX_OPENID: openid, WX_APPID: appId };
const rpcUrl = 'https://payment-acceptance-staging-example.sh.run.tcloudbase.com/mqtt/payment/acceptance/identity-rpc';
const preparation = {
  preparationRef: 'I' + 'ab'.repeat(14),
  status: 'pending',
  expiresAt: '2026-11-23T05:20:00.000Z'
};

function fixture() {
  const requests = [];
  const invoke = createHandler({
    settings: {
      PAYMENT_ENV_ID: envId,
      PAYMENT_APP_ID: appId,
      PAYMENT_IDENTITY_HMAC_KEY: Buffer.alloc(32, 1).toString('base64'),
      PAYMENT_IDENTITY_PREPARATION_HMAC_KEY: Buffer.alloc(32, 2).toString('base64'),
      PAYMENT_IDENTITY_PREPARATION_RPC_URL: rpcUrl
    },
    now: () => Date.parse('2026-11-23T05:00:00Z'),
    request: async (destination, { body }) => {
      requests.push({ destination, claims: JSON.parse(Buffer.from(JSON.parse(body).proof.split('.')[0], 'base64url')) });
      return { ok: true, json: async () => ({ code: 0, data: preparation }) };
    }
  });
  return { invoke, requests };
}

test('the actual CloudBase SDK accepts modern and legacy raw invocation context for identity preparation', async () => {
  const shape = [
    { namespace: envId, environment: JSON.stringify(verified) },
    { environ: `WX_OPENID=${openid};WX_APPID=${appId};TCB_ENV=${envId}` }
  ];
  const { invoke, requests } = fixture();
  const event = { action: 'prepareIdentity', sessionRef, userInfo: { openId: 'untrusted-event-user', appId: 'untrusted-event-app' } };
  for (const context of shape) assert.deepEqual(await invoke(event, context), { code: 0, data: preparation });
  assert.equal(requests.length, shape.length);
  for (const { destination, claims } of requests) {
    assert.equal(destination, rpcUrl);
    assert.equal(claims.openid, openid);
    assert.equal(claims.appid, appId);
    assert.equal(claims.env, envId);
    assert.equal(claims.op, 'prepare');
    assert.equal(claims.ref, sessionRef);
  }
});

test('event identity cannot replace missing, malformed or inconsistent raw invocation context', async () => {
  const { invoke, requests } = fixture();
  const event = { action: 'prepareIdentity', sessionRef, userInfo: { openId: openid, appId, envId } };
  const invalid = [
    undefined,
    { namespace: envId, environment: '{' },
    { namespace: envId, environment: JSON.stringify({ WX_APPID: appId }) },
    { namespace: envId, environment: JSON.stringify({ ...verified, WX_APPID: 'wx-other-app' }) },
    { namespace: 'other-environment', environment: JSON.stringify({ ...verified, TCB_ENV: envId }) },
    { environ: `WX_OPENID=${openid};WX_APPID=${appId};TCB_ENV=other-environment` }
  ];
  for (const context of invalid) {
    assert.equal((await invoke(event, context)).code, 'PAYMENT_IDENTITY_UNAVAILABLE');
    assert.equal((await invoke({ ...event, ...verified, TCB_ENV: envId, namespace: envId,
      environment: JSON.stringify(verified) }, context)).code, 'PAYMENT_IDENTITY_UNAVAILABLE');
  }
  assert.deepEqual(requests, []);
});
