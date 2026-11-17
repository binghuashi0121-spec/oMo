const { withNavigationLayout } = require('../../utils/navigationLayout');
const { refundDisplay } = require('../../utils/refundDisplay');
const { callBridge, isBridgeSuccess } = require('../../utils/bridgeApi');

function getSafeNumber(value, fallback = 0) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

function formatMoney(value) {
  return `${getSafeNumber(value).toFixed(2)}元`;
}

function formatDateTime(value) {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';

  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hour = date.getHours();
  const minute = String(date.getMinutes()).padStart(2, '0');
  return `${month}月${day}日 ${hour}:${minute}`;
}

function formatDuration(startTime, endTime) {
  const start = new Date(startTime).getTime();
  const end = new Date(endTime).getTime();

  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    return '-';
  }

  const totalSeconds = Math.floor((end - start) / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);

  if (hours > 0) {
    return `${hours}小时${minutes}分钟`;
  }

  return `${minutes}分钟`;
}

function buildRefundTimeText(settlement, trip) {
  const refund = refundDisplay(settlement, trip);
  return refund.time ? formatDateTime(refund.time) : refund.label;
}

Page(withNavigationLayout({
  data: {
    trip: null,
    settlement: null,
    loading: true
  },

  onShareAppMessage() {
    return {};
  },

  onLoad(options) {
    this._tripId = options.tripId;
    if (!this._tripId) {
      wx.showToast({ title: '缺少订单 ID', icon: 'none' });
      this.setData({ loading: false });
    }
  },

  onShow() {
    this._hidden = false;
    if (!this._tripId) return;
    this.fetchTripDetails(this._tripId);
    clearInterval(this._billingTimer);
    this._billingTimer = setInterval(() => this.fetchTripDetails(this._tripId, true), 15000);
  },

  onHide() {
    this._hidden = true;
    this._requestVersion = (this._requestVersion || 0) + 1;
    this._fetching = false;
    clearInterval(this._billingTimer);
  },

  onUnload() { this.onHide(); },

  async fetchTripDetails(tripId, silent = false) {
    if (this._fetching || this._hidden) return;
    this._fetching = true;
    const version = this._requestVersion = (this._requestVersion || 0) + 1;
    try {
      const result = await callBridge({
        path: '/trip/detail',
        method: 'GET',
        data: { tripId }
      });

      if (this._hidden || version !== this._requestVersion) return;
      if (!isBridgeSuccess(result)) throw new Error(result.msg || '获取订单失败');

      const payload = result && result.data ? result.data : {};
      const trip = payload.trip || null;
      const settlement = payload.settlement || null;

      if (!trip) {
        wx.showToast({ title: '订单不存在', icon: 'none' });
        this.setData({ loading: false });
        return;
      }

      const billing = payload.billing;
      const centsText = value => Number.isInteger(value) ? formatMoney(value / 100) : '—';
      const paymentDisplay = refundDisplay(settlement, trip);
      const displayTrip = {
        ...trip,
        displayOrderNo: trip.orderNo || trip.tripId || trip._id,
        originalCostText: centsText(billing?.originalAmountCents),
        adjustmentText: `${Number.isInteger(billing?.adjustmentAmountCents) && billing.adjustmentAmountCents > 0 ? '+' : ''}${centsText(billing?.adjustmentAmountCents)}`,
        effectiveCostText: centsText(billing?.effectiveAmountCents),
        displayVehicleId: trip.ugvID || trip.vehicleId || '-',
        displayVehicleModel: trip.vehicleModel || '默认服务区车型',
        orderStatusText: trip.status === 'completed' ? '已完成' : (trip.status || '未知'),
        depositText: settlement ? formatMoney(settlement.depositAmount) : '200.00元',
        estimatedCostText: formatMoney(trip.cost),
        paidCostText: paymentDisplay.real ? formatMoney((settlement.payerDepositAmountFen ?? settlement.depositAmountFen ?? 0) / 100) : '演示，无真实收款',
        transactionIdText: paymentDisplay.transactionId,
        paymentLabel: paymentDisplay.real ? '实收押金' : '演示支付',
        formattedPaymentTime: paymentDisplay.real ? '请在微信账单查看' : '演示（未付款）',
        formattedStartTime: formatDateTime(trip.startTime),
        formattedEndTime: formatDateTime(trip.endTime),
        refundTimeText: buildRefundTimeText(settlement, trip),
        formattedDuration: formatDuration(trip.startTime, trip.endTime)
      };

      this.setData({
        trip: displayTrip,
        settlement,
        loading: false,
        refreshError: ''
      });
    } catch (err) {
      if (this._hidden || version !== this._requestVersion) return;
      if (!silent) wx.showToast({ title: '获取订单失败', icon: 'none' });
      this.setData({ loading: false, refreshError: '更新失败，请稍后重试' });
    } finally {
      if (version === this._requestVersion) this._fetching = false;
    }
  },

  onClick() {
    setTimeout(() => {
      const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
      if (Array.isArray(pages) && pages.length > 1) {
        wx.navigateBack({ delta: 1 });
        return;
      }

      wx.reLaunch({ url: '/pages/shouye2/shouye2' });
    }, 200);
  },

  onClick_1() {
    wx.navigateTo({ url: '/pages/bangzhu_I/bangzhu_I' });
  },

  onClick_2() {
    wx.navigateTo({ url: '/pages/guzhangbaoxiu/guzhangbaoxiu' });
  },

  onClick_3() {
    const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
    if (Array.isArray(pages) && pages.length > 1) {
      wx.navigateBack({ delta: 1 });
      return;
    }

    wx.reLaunch({ url: '/pages/shouye2/shouye2' });
  }
}));
