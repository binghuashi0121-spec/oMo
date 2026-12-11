'use strict';

const { APP, ENV, CAMPAIGN, ORDERS, REFUNDS, key, ids, checkConfig, checkRemote, validateOrder, fail } = require('./cashier');
const RECEIPTS = 'payment_notify_receipts';
const transactionId = value => typeof value === 'string' && /^\d{10,64}$/.test(value);

function refundStatus(resource) {
  const code = resource.refund_status || resource.status;
  const status = { SUCCESS: 'success', PROCESSING: 'processing', CLOSED: 'closed', ABNORMAL: 'failed' }[code];
  if (!status) fail(409, 'REFUND_STATE_UNKNOWN');
  return status;
}

// Every refund comes from the single paid test order. The merchant scopes signed
// direct-merchant API queries; WeChat includes mchid in the decrypted callback.
function validateRefund(p, r, resource, merchant, isNotification) {
  const fixed = ids(merchant, 'pay'), amount = resource.amount;
  if (!r || r.paymentId !== fixed.order || r.outRefundNo !== fixed.refundNo || r.campaignId !== CAMPAIGN ||
      r.amountFen !== 100 || r.totalFen !== 100 || r.outTradeNo !== p.outTradeNo || r.transactionId !== p.transactionId ||
      (isNotification && resource.mchid !== merchant) || (resource.mchid !== undefined && resource.mchid !== merchant) ||
      resource.out_trade_no !== p.outTradeNo || resource.out_refund_no !== fixed.refundNo ||
      resource.transaction_id !== p.transactionId || !transactionId(resource.refund_id) ||
      (r.refundId && r.refundId !== resource.refund_id) || amount?.total !== 100 || amount.refund !== 100 ||
      (amount.currency !== undefined && amount.currency !== 'CNY') ||
      (amount.payer_refund !== undefined && amount.payer_refund !== 100)) fail(409, 'REFUND_MISMATCH');
}

async function persistRefund(tx, env, provider, resource, notification, date) {
  const merchant = provider.mchId, fixed = ids(merchant, 'pay');
  const p = validateOrder(await tx.get(ORDERS, fixed.order), env, 'pay', merchant);
  const r = await tx.get(REFUNDS, fixed.refund);
  if (p.status !== 'success' || !p.paymentNotifiedAt) fail(409, 'PAYMENT_CALLBACK_REQUIRED');
  validateRefund(p, r, resource, merchant, Boolean(notification));
  const incoming = refundStatus(resource);
  // A delayed API processing response must not reopen a completed refund.
  const status = r.status === 'success' || (incoming === 'processing' && ['closed','failed'].includes(r.status)) ? r.status : incoming;
  const patch = { status, refundId: resource.refund_id, updatedAt: date };
  if (notification && (!r.refundNotifiedAt || (incoming === 'success' && r.refundNotificationStatus !== 'success'))) {
    Object.assign(patch, { refundNotifiedAt: date, refundNotificationId: notification.id, refundNotificationStatus: incoming });
  }
  await tx.update(REFUNDS, fixed.refund, patch);
  await tx.update(ORDERS, fixed.order, { refundStatus: status, refundId: fixed.refund, updatedAt: date });
  return status;
}

async function notification({ store, env, provider, kind, headers, raw, clock = Date.now }) {
  checkConfig(env, provider);
  let event;
  try { event = provider.verifyNotification({ headers, rawBody: raw }); }
  catch { fail(400, 'NOTIFICATION_VERIFICATION_FAILED'); }
  if (!/^[\w-]{1,128}$/.test(event.id || '') || !event.resource) fail(400, 'NOTIFICATION_INVALID');
  const merchant = provider.mchId, resource = event.resource, date = new Date(clock());
  let purpose;
  if (kind === 'payment' && event.eventType === 'TRANSACTION.SUCCESS') {
    purpose = ['cancel','pay'].find(v => ids(merchant, v).trade === resource.out_trade_no);
  } else if (kind === 'refund' && ['REFUND.SUCCESS','REFUND.CLOSED','REFUND.ABNORMAL'].includes(event.eventType) &&
      event.eventType === 'REFUND.' + resource.refund_status && resource.out_refund_no === ids(merchant,'pay').refundNo) {
    purpose = 'pay';
  }
  if (!purpose) fail(409, 'NOTIFICATION_OUTSIDE_BATCH');
  const fixed = ids(merchant, purpose), receiptKey = key([ENV, merchant, event.id].join('|'));
  await store.transaction(async tx => {
    const receipt = await tx.get(RECEIPTS, receiptKey);
    if (receipt && (receipt.eventId !== event.id || receipt.outTradeNo !== fixed.trade || receipt.eventType !== event.eventType ||
        receipt.transactionId !== resource.transaction_id || (kind === 'refund' && receipt.refundId !== resource.refund_id))) fail(409, 'NOTIFICATION_CONFLICT');
    const p = validateOrder(await tx.get(ORDERS, fixed.order), env, purpose, merchant);
    if (kind === 'payment') {
      checkRemote(p, resource);
      if (resource.trade_state !== 'SUCCESS' || resource.trade_type !== 'JSAPI' || resource.payer?.openid !== p.openid ||
          resource.amount?.total !== 100 || resource.amount.payer_total !== 100 || resource.amount.currency !== 'CNY' ||
          !transactionId(resource.transaction_id) || !Number.isFinite(Date.parse(resource.success_time)) ||
          !['pending','success'].includes(p.status) || (p.transactionId && p.transactionId !== resource.transaction_id)) fail(409, 'PAYMENT_MISMATCH');
      // Use the same transaction document ID as the existing payment service.
      const txn = key(merchant + ':' + resource.transaction_id, 28);
      const existing = await tx.get('payment_transactions', txn);
      if (existing && (existing.paymentId !== fixed.order || existing.mchId !== merchant ||
          existing.transactionId !== resource.transaction_id)) fail(409, 'TRANSACTION_CONFLICT');
      if (!existing) await tx.set('payment_transactions', txn, { transactionId: resource.transaction_id, paymentId: fixed.order, mchId: merchant });
      if (!p.paymentNotifiedAt) {
        await tx.update(ORDERS, fixed.order, { status: 'success', transactionId: resource.transaction_id, paidAt: resource.success_time,
          payerAmountFen: 100, paymentNotifiedAt: date, paymentNotificationId: event.id, paymentNotificationTransactionId: resource.transaction_id,
          unexpectedPayment: purpose === 'cancel', updatedAt: date });
      }
    } else {
      if (!receipt) await persistRefund(tx, env, provider, resource, event, date);
    }
    if (!receipt) await tx.set(RECEIPTS, receiptKey, { envId: ENV, campaignId: CAMPAIGN, eventId: event.id, eventType: event.eventType,
      outTradeNo: fixed.trade, transactionId: resource.transaction_id, receivedAt: date,
      ...(kind === 'refund' ? { refundId: resource.refund_id } : {}) });
  });
}

module.exports = { notification, persistRefund };
