const { withNavigationLayout } = require('../../utils/navigationLayout');
const { callBridge, isBridgeSuccess } = require('../../utils/bridgeApi');
const { refundDisplay } = require('../../utils/refundDisplay');
const {
  shibinghuaSafeArray,
  shibinghuaSafeObject,
  shibinghuaSafeStorage,
  shibinghuaSafeString
} = require('../../utils/shibinghuaDefensive');

Page(withNavigationLayout({
  data: {
    routeSnapshotUrl: '',
    mapLatitude: 39.909187,
    mapLongitude: 116.397451,
    mapScale: 14,
    trackPolyline: [],
    hasRoute: false,
    tripId: '',
    paymentId: '',
    deposit: '0.00',
    totalFee: '0.00',
    refund: '0.00',
    refundStatusText: '退款状态查询中'
  },

  onLoad(options) {
    const shibinghuaOptions = shibinghuaSafeObject(options);
    const shibinghuaTripResult = shibinghuaSafeStorage('tripResult', null);
    const shibinghuaFallbackTripId = shibinghuaOptions.tripId ? shibinghuaSafeString(shibinghuaOptions.tripId) : '';

    if (shibinghuaTripResult) {
      const shibinghuaSettlement = shibinghuaSafeObject(shibinghuaTripResult.settlement);
      const shibinghuaPricing = shibinghuaSafeObject(shibinghuaTripResult.pricing);
      this.setData({
        deposit: Number(shibinghuaSettlement.deposit || 0).toFixed(2),
        totalFee: Number(shibinghuaPricing.totalFee || 0).toFixed(2),
        refund: Number(shibinghuaSettlement.refund || 0).toFixed(2),
        tripId: shibinghuaTripResult.tripId || shibinghuaFallbackTripId,
        paymentId: '待查询真实流水'
      });
    } else if (shibinghuaFallbackTripId) {
      this.setData({
        tripId: shibinghuaFallbackTripId,
        paymentId: '待查询真实流水'
      });
    }

    const shibinghuaStoredPoints = shibinghuaSafeArray(shibinghuaSafeStorage('lastRouteTrackPoints', []));
    const shibinghuaStoredCenter = shibinghuaSafeStorage('lastRouteMapCenter', null);

    if (shibinghuaStoredPoints.length > 1) {
      const shibinghuaCenter =
        shibinghuaStoredCenter || shibinghuaStoredPoints[Math.floor(shibinghuaStoredPoints.length / 2)];
      const shibinghuaSafeCenter = shibinghuaSafeObject(shibinghuaCenter);

      this.setData({
        trackPolyline: [
          {
            points: shibinghuaStoredPoints,
            color: '#007AFF',
            width: 4,
            dottedLine: false
          }
        ],
        mapLatitude: Number(shibinghuaSafeCenter.latitude) || this.data.mapLatitude,
        mapLongitude: Number(shibinghuaSafeCenter.longitude) || this.data.mapLongitude,
        mapScale: Number(shibinghuaSafeCenter.scale) || this.data.mapScale,
        hasRoute: true
      });
    } else {
      this.setData({ hasRoute: false });
    }
  },

  async onShow() {
    if (!this.data.tripId) return;
    try {
      let result = await callBridge({ path: '/trip/detail', data: { tripId: this.data.tripId } });
      if (!isBridgeSuccess(result)) throw new Error(result?.msg || '无法查询');
      let { trip, settlement } = result.data || {};
      if (trip?.paymentProvider === 'wechat' && trip.paymentId) {
        // Querying cannot initiate another payment. It reconciles an existing refund request.
        await callBridge({ path: `/payment/orders/${encodeURIComponent(trip.paymentId)}?sync=1` });
        result = await callBridge({ path: '/trip/detail', data: { tripId: this.data.tripId } });
        if (isBridgeSuccess(result)) ({ trip, settlement } = result.data || {});
      }
      const display = refundDisplay(settlement, trip);
      this.setData({ refundStatusText: display.label, paymentId: display.transactionId,
        deposit: Number(settlement?.depositAmount || 0).toFixed(2), totalFee: Number(settlement?.total || trip?.cost || 0).toFixed(2),
        refund: Number(settlement?.refundAmount || 0).toFixed(2) });
    } catch { this.setData({ refundStatusText: '退款状态暂未确认，请稍后重试或联系客服' }); }
  },

  onShareAppMessage() {
    return {};
  },

  onClick() {
    if (this.data.tripId) {
      wx.reLaunch({ url: '/pages/mingxi/mingxi?tripId=' + encodeURIComponent(shibinghuaSafeString(this.data.tripId)) });
      return;
    }

    wx.reLaunch({ url: '/pages/wode/wode' });
  }
}));
