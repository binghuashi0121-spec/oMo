const { createPaymentService, RULES_VERSION } = require(process.env.OMO_PAYMENT_SERVICE_UNDER_TEST || '../paymentService');
const { memoryDatabase } = require('./payment-memory');

function createRentalPaymentFixture(sdkStyle = false) {
  let time = Date.parse('2026-10-14T08:00:00Z');
  const db = memoryDatabase({ vehicles: { car: {
    ugvID: 'OMO_0008', scenicAreaId: 'tianmashan', status: 'available', lat: 28.18, lng: 112.94,
    lastReportAt: time, statusInfo: { total_metre: 1000 }
  } } }, sdkStyle);
  const transactions = {};
  const refunds = {};
  const calls = { create: 0, refund: 0, close: 0 };
  const provider = {
    enabled: true, appId: 'wx6443442c17eb3220', mchId: '1234567890',
    async createJsapi({ outTradeNo }) {
      calls.create++;
      transactions[outTradeNo] ||= { trade_state: 'NOTPAY' };
      return { prepay_id: 'wx_prepay' };
    },
    async queryPayment(id) {
      if (!transactions[id]) throw Object.assign(new Error('missing'), { code: 'ORDER_NOT_EXIST' });
      return transactions[id];
    },
    async closePayment(id) {
      calls.close++;
      if (transactions[id]?.trade_state === 'SUCCESS') throw Object.assign(new Error('paid'), { code: 'ORDERPAID' });
      transactions[id] = { trade_state: 'CLOSED' };
    },
    buildClientPayment() { return { package: 'prepay_id=wx_prepay' }; },
    async requestRefund({ outRefundNo, outTradeNo, totalFen, amountFen }) {
      calls.refund++;
      return refunds[outRefundNo] ||= {
        out_refund_no: outRefundNo, out_trade_no: outTradeNo, transaction_id: transactions[outTradeNo].transaction_id,
        refund_id: `wx_${outRefundNo}`, amount: { total: totalFen, refund: amountFen, currency: 'CNY' }, status: 'PROCESSING'
      };
    },
    async queryRefund(id) { return refunds[id]; }
  };
  const env = {
    TCB_ENV: 'omo-test', WECHAT_PAY_LIVE_APPROVED: 'true', WECHAT_PAY_ACCEPT_NEW_ORDERS: 'true',
    WECHAT_PAY_RULES_VERSION: RULES_VERSION, PAYMENT_ODOMETER_VERIFIED: 'true', PAYMENT_ODOMETER_FIELD: 'total_metre',
    PAYMENT_ODOMETER_MAX_SPEED_MPS: '5', PAYMENT_ODOMETER_MAX_GAP_MS: '60000',
    PAYMENT_ODOMETER_EVIDENCE_REF: 'synthetic-test-policy-not-real-acceptance'
  };
  const service = createPaymentService({ db, provider, env, now: () => time, identityReady: true, isVehicleControlReady: () => true });
  const create = () => service.create({ openid: 'user-one', ugvID: 'OMO_0008', idempotencyKey: 'request-key-one' });
  const success = id => transactions[id] = {
    appid: provider.appId, mchid: provider.mchId, out_trade_no: id, payer: { openid: 'user-one' },
    amount: { total: 20000, payer_total: 20000, currency: 'CNY' }, trade_state: 'SUCCESS', trade_type: 'JSAPI',
    transaction_id: `wx_${id}`, success_time: new Date(time).toISOString()
  };
  async function advance(ms, targetReading) {
    const start = time, initial = db.dump().vehicles.car.statusInfo.total_metre;
    while (time < start + ms) {
      time = Math.min(time + 30000, start + ms);
      const reading = targetReading == null ? initial : initial + (targetReading - initial) * (time - start) / ms;
      await db.runTransaction(async tx => {
        const vehicle = (await tx.collection('vehicles').doc('car').get()).data;
        const updated = { ...vehicle, lastReportAt: time, statusInfo: { total_metre: reading } };
        await service.recordMeterSample(tx, updated, time);
        await tx.collection('vehicles').doc('car').update({ lastReportAt: time, statusInfo: updated.statusInfo });
      });
    }
  }
  return { db, service, provider, env, calls, transactions, refunds, create, success, now: () => time, advance };
}

module.exports = { createRentalPaymentFixture };
