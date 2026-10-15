function refundDisplay(settlement, trip = {}) {
  const real = settlement?.paymentProvider === 'wechat' && trip.paymentProvider === 'wechat';
  if (!real) return { real: false, label: '演示退款（无真实资金划转）', time: null, transactionId: '演示数据，无微信流水' };
  if (!(Number(settlement.refundAmountFen) > 0)) return { real: true, label: '无需退款', time: null, transactionId: trip.transactionId || settlement.transactionId || '待核对' };
  const status = settlement.refundStatus;
  const label = status === 'success' ? '退款成功（以微信账单核对）' : status === 'failed' || status === 'closed' ? '退款异常，请联系客服' : '退款处理中，尚未确认到账';
  return { real: true, label, time: status === 'success' ? settlement.refundTime || settlement.refundedAt || null : null,
    transactionId: trip.transactionId || settlement.transactionId || '待核对' };
}
module.exports = { refundDisplay };
