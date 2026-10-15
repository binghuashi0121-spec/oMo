// Payment truth always comes from Bridge. No local OpenID, amount or success flag is trusted.
function createPaymentFlow({ callBridge, requestPayment, makeKey = () => `pay_${Date.now()}_${Math.random().toString(36).slice(2)}` }) {
  let inFlight = null;
  const keys = new Map();
  async function api(path, method = 'GET', data) {
    const result = await callBridge({ path, method, data: data || {} });
    if (String(result?.code) !== '0') throw new Error(result?.msg || '支付状态未确认，请稍后重试');
    return result.data;
  }
  const refresh = payment => api(`/payment/orders/${encodeURIComponent(payment.paymentId)}?sync=1`);
  async function pay(ugvID) {
    const config = await api('/payment/config');
    if (!config.enabled) throw new Error('微信支付尚未开通，请联系客服');
    let payment = await api('/payment/active');
    if (payment && payment.ugvID !== ugvID) throw new Error('存在其他车辆的支付，请先恢复或取消原订单');
    if (payment?.status === 'success') return refresh(payment);
    if (!payment || payment.status === 'closed') {
      if (!keys.has(ugvID)) keys.set(ugvID, makeKey());
      payment = await api('/payment/orders', 'POST', { ugvID, idempotencyKey: keys.get(ugvID) });
    }
    if (payment.status === 'closed') { keys.delete(ugvID); return payment; }
    if (!payment.clientPayment && payment.status === 'pending') payment = await api(`/payment/orders/${encodeURIComponent(payment.paymentId)}/retry`, 'POST');
    if (payment.clientPayment) {
      // Even cancel/failure may race a successful debit. Query after every outcome.
      try { await requestPayment(payment.clientPayment); } catch {}
    }
    return refresh(payment);
  }
  return {
    pay(ugvID) {
      if (inFlight) return inFlight;
      inFlight = pay(ugvID).finally(() => { inFlight = null; });
      return inFlight;
    },
    async recover() { const payment = await api('/payment/active'); return payment ? refresh(payment) : null; },
    async cancel() {
      const payment = await api('/payment/active');
      if (!payment) return null;
      const result = await api(`/payment/orders/${encodeURIComponent(payment.paymentId)}/close`, 'POST');
      if (result.status === 'closed') keys.delete(payment.ugvID);
      return result;
    }
  };
}
function canEnterTrip(payment) {
  return payment?.status === 'success' && payment.fulfillmentStatus === 'ready' &&
    Boolean(payment.trip?.tripId) && ['waiting_pickup', 'active'].includes(payment.trip.status);
}
function paymentStatusText(payment) {
  if (payment?.refundStatus === 'success') return '退款已成功，请在微信账单核对';
  if (['failed', 'closed'].includes(payment?.refundStatus)) return '退款异常，客服正在处理';
  if (payment?.refundStatus) return '退款处理中，到账以微信账单为准';
  if (payment?.status === 'closed') return '支付已关闭，车辆预占已解除';
  if (payment?.status === 'success') return canEnterTrip(payment) ? '微信付款已确认' : '已付款，正在处理用车状态';
  return '尚未确认付款，可稍后重新查询或取消';
}
module.exports = { createPaymentFlow, canEnterTrip, paymentStatusText };
