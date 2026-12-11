'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { operate } = require('./operator');
const { APP, ENV, CAMPAIGN, ORDERS, key, ids } = require('./cashier');

const merchant = '9000097396';
const openid = 'local_test_payer';
const userId = key(JSON.stringify([APP, openid]));
const transaction = '42000000000000000000001';
const env = {
  DEVICE_CASHIER_ENV_ID: ENV, WECHAT_APP_ID: APP,
  WECHAT_PAY_MCH_ID: merchant, DEVICE_CASHIER_TESTER_ID: userId
};

function fixture(purpose) {
  const fixed = ids(merchant, purpose);
  const local = {
    appId: APP, mchId: merchant, devicePurpose: purpose, outTradeNo: fixed.trade, campaignId: CAMPAIGN,
    kind: 'payment_acceptance', provider: 'wechat', scenicAreaId: 'payment_acceptance',
    amountFen: 100, currency: 'CNY', userId, openid, status: 'pending'
  };
  const remote = {
    appid: APP, mchid: merchant, out_trade_no: fixed.trade, trade_state: 'NOTPAY',
    trade_type: 'JSAPI', payer: { openid }, amount: { total: 100, payer_total: 100, currency: 'CNY' }
  };
  const calls = [];
  const store = { async get(collection, id) {
    calls.push('store.get');
    assert.equal(collection, ORDERS);
    assert.equal(id, fixed.order);
    return Object.freeze({ ...local });
  } };
  const provider = { enabled: true, appId: APP, mchId: merchant, async queryPayment(id) {
    calls.push('queryPayment');
    assert.equal(id, fixed.trade);
    return remote;
  } };
  const read = (outTradeNo = fixed.trade) => operate({ env, provider, store, action: 'read-payment', outTradeNo });
  return { local, remote, read, calls, provider };
}

test('reads both original orders, and never promotes a query result to a payment notification', async () => {
  const cancel = fixture('cancel');
  cancel.remote.trade_state = 'CLOSED';
  const closed = await cancel.read();
  assert.equal(closed.wechatTradeState, 'CLOSED');
  assert.equal(closed.notificationTransactionMatches, null);
  assert.deepEqual(cancel.calls, ['store.get', 'queryPayment']);

  const paid = fixture('pay');
  Object.assign(paid.remote, { trade_state: 'SUCCESS', transaction_id: transaction });
  const waiting = await paid.read();
  assert.equal(waiting.wechatTradeState, 'SUCCESS');
  assert.equal(waiting.localPaymentStatus, 'pending');
  assert.equal(waiting.paymentNotificationReceived, false);
  assert.equal(waiting.notificationTransactionMatches, null);
  Object.assign(paid.local, { status: 'success', paymentNotifiedAt: new Date(),
    paymentNotificationTransactionId: transaction, transactionId: transaction });
  assert.equal((await paid.read()).notificationTransactionMatches, true);
  paid.local.paymentNotificationTransactionId += '2';
  assert.equal((await paid.read()).notificationTransactionMatches, false);
  assert.doesNotMatch(JSON.stringify(await paid.read()), new RegExp(openid + '|' + transaction + '|' + merchant));
});

test('rejects arbitrary orders before access and rejects an unsigned or mismatched provider response', async () => {
  const f = fixture('pay');
  await assert.rejects(f.read('OC' + 'a'.repeat(24)), { detail: 'CONFIRM_ORDER_AND_ACTION' });
  assert.deepEqual(f.calls, []);
  f.local.userId = 'different';
  await assert.rejects(f.read(), { detail: 'ORDER_MISMATCH' });
  assert.deepEqual(f.calls, ['store.get']);
  f.local.userId = userId;
  f.remote.mchid = '9000007396';
  await assert.rejects(f.read(), { detail: 'REMOTE_ORDER_MISMATCH' });
  f.remote.mchid = merchant;
  Object.assign(f.remote, { trade_state: 'SUCCESS', transaction_id: transaction, payer: {} });
  await assert.rejects(f.read(), { detail: 'REMOTE_ORDER_MISMATCH' });
  f.provider.queryPayment = async () => { throw new Error('WECHAT_PAY_INVALID_SIGNATURE'); };
  await assert.rejects(f.read(), /WECHAT_PAY_INVALID_SIGNATURE/);
});
