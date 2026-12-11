const { withNavigationLayout } = require('../../utils/navigationLayout');
const { VEHICLE, request, validId, ridePage, receiptPage, home, dialog } = require('../../utils/scanRide');

Page(withNavigationLayout({
  data: { serialText: '', modelText: '识别中', capacityText: '—', rangeText: '—', ready: false, working: false, error: '', buttonText: '' },
  onLoad(options) { this.vehicle = options?.ugvID; },
  onShow() { return this.identify(); },
  onUnload() { this.closed = true; },
  onClick: home,
  onClick_1() { wx.navigateTo({ url: '/pages/bangzhu_D/bangzhu_D' }); },
  async identify() {
    this.setData({ ready: false, error: '' });
    if (this.vehicle !== VEHICLE) { this.setData({ error: '请返回首页，扫描本次指定的模拟车码' }); return; }
    try {
      const [v, orders] = await Promise.all([
        request('/vehicleStatus', { ugvID: this.vehicle }), request('/trip/list')
      ]);
      if ((v?.ugvID || v?._id) !== VEHICLE) throw new Error('模拟车辆身份未确认，请重试');
      if (!Array.isArray(orders) || orders.length > 1) throw new Error('本批行程状态尚未确认');
      this.previous = orders[0] || null;
      if (this.previous && (this.previous.ugvID !== VEHICLE || !validId(this.previous.tripId) ||
          !['waiting_pickup','active','completed'].includes(this.previous.status))) throw new Error('模拟订单信息不匹配');
      const buttonText = this.previous?.status === 'completed' ? '查看本次结算' :
        this.previous?.status === 'active' ? '继续本次行程' : '开始模拟行程';
      if (!this.closed) this.setData({ ready: true, buttonText, serialText: VEHICLE, modelText: v.model || '鸥眸模拟观光车',
        capacityText: v.capacityText || '2人', rangeText: v.rangeText || '—' });
    } catch (e) { if (!this.closed) this.setData({ error: e.message }); }
  },
  async onClick_2() {
    if (this.busy) return;
    if (!this.data.ready) return this.identify();
    this.busy = true; this.setData({ working: true });
    try {
      const trip = this.previous || await request('/trip/unlock', { ugvID: this.vehicle });
      if (!validId(trip?.tripId)) throw new Error('模拟订单号未确认');
      const tripId = trip.tripId;
      const detail = await request('/trip/detail', { tripId });
      if (detail?.trip?.status === 'completed') { if (!this.closed) wx.redirectTo({ url: receiptPage(tripId) }); return; }
      if (detail?.trip?.status !== 'active') await request('/trip/start', { tripId });
      if (!this.closed) wx.redirectTo({ url: ridePage(tripId) });
    } catch (e) { if (!this.closed) dialog(e); }
    finally { this.busy = false; if (!this.closed) this.setData({ working: false }); }
  }
}));
