'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { APP_ID, ENV_ID, probe, main } = require('./probe-new-appid');

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'omo-binding-probe-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const merchant = '9000007396', openid = 'fixture_verified_payer';
  const tripOrderNo = 'OM0000000000000001';
  const env = { TCB_ENV: ENV_ID, WECHAT_APP_ID: APP_ID, WECHAT_PAY_MCH_ID: merchant, OMO_BINDING_EXPECTED_MCH_ID: merchant,
    OMO_BINDING_VERIFIED_TRIP_ORDER_NO: tripOrderNo, OMO_BINDING_STATE_DIR: directory,
    OMO_BINDING_CALLBACK_ORIGIN: 'https://target.invalid', WECHAT_PAY_NOTIFY_URL: 'https://target.invalid/mqtt/payment/notify/payment',
    WECHAT_PAY_REFUND_NOTIFY_URL: 'https://target.invalid/mqtt/payment/notify/refund' };
  const userId = createHash('sha256').update(JSON.stringify([APP_ID, openid])).digest('hex').slice(0, 24);
  const trip = { orderNo: tripOrderNo, appId: APP_ID, userId, openid, status: 'cancelled', simulation: true,
    acceptanceBatchId: 'omo-native-acceptance-20261209-v1' };
  const user = { openid, appId: APP_ID, status: 'active' };
  const db = { collection(name) {
    return {
      where(condition) { assert.deepEqual(condition, { orderNo: tripOrderNo }); return this; },
      doc(id) { assert.equal(id, userId); return this; }, field() { return this; }, limit() { return this; },
      async get() { assert.ok(['trips', 'User'].includes(name)); return { data: [name === 'trips' ? trip : user] }; }
    };
  } };
  const remote = { creates: 0, closes: 0, queries: 0, order: null };
  const provider = { appId: APP_ID, mchId: merchant, enabled: true,
    async queryPayment(outTradeNo) {
      remote.queries++;
      if (!remote.order) throw Object.assign(new Error(), { code: 'ORDER_NOT_EXIST', status: 404 });
      assert.equal(remote.order.out_trade_no, outTradeNo);
      return { ...remote.order };
    },
    async createJsapi({ outTradeNo, amountFen, openid: payer }) {
      remote.creates++;
      assert.equal(amountFen, 100);
      assert.equal(payer, openid);
      assert.equal(remote.order, null);
      remote.order = { appid: APP_ID, mchid: merchant, out_trade_no: outTradeNo, trade_state: 'NOTPAY',
        trade_type: 'JSAPI', amount: { total: 100, currency: 'CNY' }, payer: { openid } };
      return { prepay_id: 'fixture_private_prepay' };
    },
    async closePayment() { assert.equal(remote.order.trade_state, 'NOTPAY'); remote.closes++; remote.order.trade_state = 'CLOSED'; }
  };
  return { directory, env, db, provider, remote, trip, user };
}

test('a signed prepay and independently read CLOSED complete one unpaid order across resumes', async t => {
  const f = fixture(t);
  assert.deepEqual(await probe(f), { status: 'REMOTE_CLOSED', signedPrepay: true });
  assert.deepEqual(await probe(f), { status: 'REMOTE_CLOSED', signedPrepay: true });
  assert.equal(f.remote.creates, 1); assert.equal(f.remote.closes, 1);
  for (const marker of fs.readdirSync(f.directory)) {
    assert.match(marker, /^B[a-f0-9]{29}\.(attempted|prepay-verified|closed)$/);
    assert.equal(fs.statSync(path.join(f.directory, marker)).size, 0);
  }
});

test('a lost create reply recovers the same remote order without a replacement or false prepay proof', async t => {
  const f = fixture(t), create = f.provider.createJsapi;
  f.provider.createJsapi = async data => { await create(data); throw new Error('timeout'); };
  assert.deepEqual(await probe(f), { status: 'REMOTE_CLOSED', signedPrepay: false });
  await probe(f);
  assert.equal(f.remote.creates, 1);
});

test('a signed decline cannot turn into another attempt on restart', async t => {
  const f = fixture(t);
  f.provider.createJsapi = async () => { f.remote.creates++; throw Object.assign(new Error(), { code: 'APPID_MCHID_NOT_MATCH', status: 400 }); };
  assert.deepEqual(await probe(f), { status: 'NO_REMOTE_ORDER_OBSERVED', createCode: 'APPID_MCHID_NOT_MATCH', signedPrepay: false });
  assert.equal((await probe(f)).status, 'NO_REMOTE_ORDER_OBSERVED');
  assert.equal(f.remote.creates, 1);
});

test('an unverified not-found response cannot trigger create', async t => {
  const f = fixture(t);
  f.provider.queryPayment = async () => { throw Object.assign(new Error('network issue'), { code: 'ORDER_NOT_EXIST' }); };
  await assert.rejects(probe(f), { code: 'ORDER_NOT_EXIST' });
  assert.equal(f.remote.creates, 0);
});

test('concurrent processes may recover or observe a pending order, but create at most one', async t => {
  const f = fixture(t);
  const results = await Promise.allSettled([probe(f), probe(f), probe(f)]);
  assert.equal(f.remote.creates, 1);
  assert.ok(results.some(r => r.status === 'fulfilled' && r.value.status === 'REMOTE_CLOSED'));
});

test('paid, user-paying or refund states trigger neither close nor refund', async t => {
  for (const tradeState of ['SUCCESS', 'USERPAYING', 'REFUND']) {
    const f = fixture(t), create = f.provider.createJsapi;
    f.provider.createJsapi = async data => { const reply = await create(data); f.remote.order.trade_state = tradeState; return reply; };
    assert.equal((await probe(f)).remoteState, tradeState);
    assert.equal(f.remote.closes, 0);
  }
});

test('close timeout requires a signed order read, and same-number recovery finishes later', async t => {
  const f = fixture(t), close = f.provider.closePayment;
  f.provider.closePayment = async () => { throw new Error('timeout'); };
  assert.equal((await probe(f)).status, 'CLOSE_PENDING');
  f.provider.closePayment = close;
  assert.equal((await probe(f)).status, 'REMOTE_CLOSED');
  assert.equal(f.remote.creates, 1);
});

test('remote amount, target environment, merchant identity and callback mismatches fail closed', async t => {
  const f = fixture(t), create = f.provider.createJsapi;
  f.provider.createJsapi = async data => { const r = await create(data); f.remote.order.amount.total = 20000; return r; };
  await assert.rejects(probe(f), { probeCode: 'REMOTE_ORDER_MISMATCH' });
  assert.equal(f.remote.closes, 0);
  for (const [key, value, code] of [['TCB_ENV', 'legacy', 'WRONG_TARGET'], ['WECHAT_APP_ID', 'other', 'WRONG_TARGET'],
    ['OMO_BINDING_EXPECTED_MCH_ID', '9111117396', 'MERCHANT_MISMATCH'], ['WECHAT_PAY_NOTIFY_URL', 'https://legacy.invalid/mqtt/payment/notify/payment', 'CALLBACK_TARGET_UNCONFIRMED']]) {
    const g = fixture(t); g.env[key] = value;
    await assert.rejects(probe(g), { probeCode: code });
    assert.equal(g.remote.queries, 0);
  }
});

test('user record must match the phone-verified simulation trip', async t => {
  const f = fixture(t);
  f.user.openid = 'other_account';
  await assert.rejects(probe(f), { probeCode: 'PAYER_NOT_VERIFIED' });
  assert.equal(f.remote.queries, 0);
});

test('CLI defaults to no network without explicit one-order mode', async () => {
  await assert.rejects(main([], {}), { probeCode: 'EXPLICIT_SINGLE_UNPAID_MODE_REQUIRED' });
});

test('unconfigured or malformed probe inputs stop before database, material or merchant access', async t => {
  const f = fixture(t);
  const forbiddenDb = { collection() { assert.fail('Should not access the database'); } };
  for (const [overrides, code] of [
    [{ OMO_BINDING_VERIFIED_TRIP_ORDER_NO: undefined }, 'VERIFIED_TRIP_ORDER_REQUIRED'],
    [{ OMO_BINDING_VERIFIED_TRIP_ORDER_NO: 'OM123' }, 'VERIFIED_TRIP_ORDER_REQUIRED'],
    [{ OMO_BINDING_STATE_DIR: undefined }, 'STATE_DIRECTORY_REQUIRED'],
    [{ OMO_BINDING_STATE_DIR: './private-state' }, 'STATE_DIRECTORY_REQUIRED'],
  ]) {
    const env = { ...f.env, ...overrides };
    await assert.rejects(probe({ ...f, env, db: forbiddenDb }), { probeCode: code });
    await assert.rejects(main(['--single-unpaid-100-fen'], env), { probeCode: code });
  }
  assert.equal(f.remote.queries, 0);
  assert.deepEqual(fs.readdirSync(f.directory), []);
});

test('a matching number from another batch or app cannot authorize a payer', async t => {
  for (const changes of [{ acceptanceBatchId: 'elsewhere' }, { appId: 'another_app' }, { status: 'waiting_pickup' }]) {
    const f = fixture(t);
    Object.assign(f.trip, changes);
    await assert.rejects(probe(f), { probeCode: 'PAYER_NOT_VERIFIED' });
    assert.equal(f.remote.queries, 0);
  }
});
