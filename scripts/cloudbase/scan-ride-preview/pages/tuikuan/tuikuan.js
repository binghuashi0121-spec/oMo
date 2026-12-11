const { withNavigationLayout } = require('../../utils/navigationLayout');
const { request, sameTrip, validId, home } = require('../../utils/scanRide');

function receipt(detail, id) {
  const { trip, runtime, settlement } = detail || {};
  if (!sameTrip(detail, id) || trip.status !== 'completed' || settlement?.simulation !== true ||
      settlement.actualPaidFen !== 0 || settlement.paymentProvider !== 'demo' ||
      settlement.tripId !== id || runtime?.simulationStage !== 'completed') throw new Error('尚未确认本单模拟结算，请刷新');
  const fee = settlement.fee;
  const values = [fee?.timeFee?.amount, fee?.distanceFee?.amount, fee?.parkingFee?.amount, settlement.total];
  if (!values.every(v => Number.isFinite(v) && v >= 0) ||
      Math.round(values[3] * 100) !== values.slice(0,3).reduce((s,n) => s + Math.round(n * 100),0)) {
    throw new Error('结算分项与总额尚未核对，请刷新');
  }
  return { orderNo: trip.orderNo, timeFee: values[0].toFixed(2), distanceFee: values[1].toFixed(2),
    parkingFee: values[2].toFixed(2), totalFee: values[3].toFixed(2), actual: (settlement.actualPaidFen / 100).toFixed(2) };
}
Page(withNavigationLayout({
  data: { record: null, error: '', working: false },
  onLoad(options) { this.tripId = options?.tripId; },
  onShow() { return this.refresh(); },
  onUnload() { this.closed = true; },
  async refresh() {
    if (this.busy) return;
    this.busy = true; this.setData({ working: true, record: null, error: '' });
    try {
      if (!validId(this.tripId)) throw new Error('缺少模拟订单编号');
      const result = receipt(await request('/trip/detail', { tripId: this.tripId }), this.tripId);
      if (!this.closed) this.setData({ record: result });
    } catch (e) { if (!this.closed) this.setData({ error: e.message }); }
    finally { this.busy = false; if (!this.closed) this.setData({ working: false }); }
  },
  onClick: home
}));
