'use strict';

const { ORDERS, REFUNDS, CAMPAIGN, ids, validateOrder, checkRemote, checkConfig, fail } = require('./cashier');
const { persistRefund } = require('./notifications');

async function readPayment(store, provider, env, outTradeNo) {
  const purpose = ['cancel', 'pay'].find(value => ids(provider.mchId, value).trade === outTradeNo);
  if (!purpose) fail(400, 'CONFIRM_ORDER_AND_ACTION');
  const fixed = ids(provider.mchId, purpose);
  const saved = await store.get(ORDERS, fixed.order);
  if (!saved) fail(404, 'ORDER_NOT_FOUND');
  const order = validateOrder(saved, env, purpose, provider.mchId);
  const remote = await provider.queryPayment(outTradeNo);
  checkRemote(order, remote);
  if (!['SUCCESS', 'REFUND', 'NOTPAY', 'CLOSED', 'REVOKED', 'USERPAYING', 'PAYERROR', 'ACCEPT'].includes(remote.trade_state)) {
    fail(409, 'UNKNOWN_WECHAT_TRADE_STATE');
  }
  if (['SUCCESS', 'REFUND'].includes(remote.trade_state) &&
      (remote.trade_type !== 'JSAPI' || remote.payer?.openid !== order.openid ||
       remote.amount?.payer_total !== 100 || typeof remote.transaction_id !== 'string' || !/^\d{10,64}$/.test(remote.transaction_id))) {
    fail(409, 'REMOTE_ORDER_MISMATCH');
  }
  const paymentNotificationReceived = Boolean(order.paymentNotifiedAt);
  return {
    purpose, outTradeNo, amountFen: order.amountFen, wechatTradeState: remote.trade_state,
    localPaymentStatus: order.status, paymentNotificationReceived,
    notificationTransactionMatches: paymentNotificationReceived ?
      Boolean(remote.transaction_id && remote.transaction_id === order.paymentNotificationTransactionId &&
        remote.transaction_id === order.transactionId) : null
  };
}

// Called only by an authenticated local operator. This module is excluded from the deployed function.
async function operate({ store, provider, env, action, outTradeNo, clock = Date.now }) {
  checkConfig(env, provider);
  if (action === 'read-payment') return readPayment(store, provider, env, outTradeNo);
  const fixed = ids(provider.mchId, 'pay');
  if (outTradeNo !== fixed.trade || !['refund-after-web-confirmed','read-refund','confirm-payer-receipt'].includes(action)) fail(400,'CONFIRM_ORDER_AND_ACTION');
  const state = await store.transaction(async tx => {
    const p = validateOrder(await tx.get(ORDERS, fixed.order), env, 'pay', provider.mchId);
    if (p.status !== 'success' || !p.paymentNotifiedAt || !p.transactionId || p.transactionId !== p.paymentNotificationTransactionId ||
        p.payerAmountFen !== 100) fail(409, 'PAID_NOTIFICATION_REQUIRED');
    const r = await tx.get(REFUNDS, fixed.refund);
    if (action === 'confirm-payer-receipt') {
      if (p.refundStatus !== 'success' || r?.status !== 'success' || !r.refundId ||
          r.paymentId !== fixed.order || r.transactionId !== p.transactionId || r.amountFen !== 100) fail(409, 'REFUND_NOT_COMPLETE');
      if (!p.receiptConfirmedAt) await tx.update(ORDERS, fixed.order, { receiptConfirmedAt: new Date(clock()) });
      return 'confirmed';
    }
    if (r) {
      if (r.outRefundNo !== fixed.refundNo || r.outTradeNo !== fixed.trade || r.paymentId !== fixed.order ||
          r.transactionId !== p.transactionId || r.amountFen !== 100 || r.totalFen !== 100) fail(409, 'REFUND_MISMATCH');
      return 'existing';
    }
    if (action !== 'refund-after-web-confirmed') fail(404, 'REFUND_NOT_REQUESTED');
    const date = new Date(clock());
    await tx.set(REFUNDS, fixed.refund, { outRefundNo: fixed.refundNo, outTradeNo: fixed.trade, paymentId: fixed.order,
      campaignId: CAMPAIGN, kind: 'payment_acceptance', transactionId: p.transactionId, scenicAreaId: 'payment_acceptance',
      amountFen: 100, totalFen: 100, status: 'requested', operatorAuthorizedAt: date, createdAt: date, updatedAt: date, nextAttemptAt: Number.MAX_SAFE_INTEGER });
    await tx.update(ORDERS, fixed.order, { refundStatus: 'requested', refundId: fixed.refund, updatedAt: date });
    return 'created';
  });
  if (state === 'confirmed') return { status: 'PAYER_RECEIPT_CONFIRMED' };
  let remote;
  if (state !== 'created') {
    try { remote = await provider.queryRefund(fixed.refundNo); }
    catch (e) {
      if (action !== 'refund-after-web-confirmed' || e.status !== 404 || !['RESOURCE_NOT_EXISTS','REFUND_NOT_EXIST','RESOURCE_NOT_EXIST'].includes(e.code)) throw e;
    }
  }
  if (!remote) {
    if (action !== 'refund-after-web-confirmed') fail(503, 'REFUND_QUERY_UNCONFIRMED');
    remote = await provider.requestRefund({ outRefundNo: fixed.refundNo, outTradeNo: fixed.trade, amountFen: 100, totalFen: 100, reason: '鸥眸真机支付验收原路全额退款' });
  }
  const status = await store.transaction(tx => persistRefund(tx, env, provider, remote, null, new Date(clock())));
  return { status, outTradeNo: fixed.trade, outRefundNo: fixed.refundNo, amountFen: 100 };
}
module.exports = { operate };
