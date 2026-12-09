const { readPhaseOneSimulationAccess } = require('../../utils/phaseOneSimulationPreview');
const { simulationVehicleId } = require('../../utils/simulationContext');

const STATUS_TEXT = { waiting_pickup: '待取车', cancelled: '已取消' };
const BLOCKED_TEXT = {
  build: '请使用鸥眸小程序开发预览打开此页。',
  login: '请返回首页，完成微信手机号登录。',
  verification: '请返回首页，等待目标库读取验证通过。'
};
const ERROR_TEXT = {
  403: '本轮验收未对当前账号或操作开放。',
  404: '本批订单状态已变化，请刷新订单。',
  409: '本批订单状态已变化，请刷新订单。',
  503: '模拟订单服务暂不可用，请稍后刷新。'
};

function orderView(order, app) {
  if (!order || typeof order.orderId !== 'string' || !/^[a-f0-9]{24}$/.test(order.orderId) ||
      typeof order.orderNo !== 'string' || !/^OM\d{16}$/.test(order.orderNo) ||
      order.vehicleId !== simulationVehicleId(app) ||
      (order.status !== 'waiting_pickup' && order.status !== 'cancelled')) {
    return null;
  }

  return {
    orderNo: order.orderNo,
    vehicleId: order.vehicleId,
    status: order.status,
    statusText: STATUS_TEXT[order.status]
  };
}

Page({
  data: { blockReason: '', blockedText: '', order: null, stateConfirmed: false, pending: '', error: '' },

  onShow() {
    return this.readOrder();
  },

  onUnload() {
    this._unloaded = true;
    this._orderToken = null;
  },

  createOrder() {
    return this.runAction('create');
  },

  readOrder() {
    return this.runAction('read');
  },

  cancelOrder() {
    return this.runAction('cancel');
  },

  backToLogin() {
    wx.reLaunch({ url: '/pages/shouye2/shouye2?promptLogin=1' });
  },

  showRestriction(reason) {
    this._orderToken = null;
    this.setData({
      blockReason: reason, blockedText: BLOCKED_TEXT[reason], order: null, stateConfirmed: false, error: ''
    });
  },

  async runAction(action) {
    if (this._inFlight || this._unloaded) return;
    const app = getApp();
    const access = readPhaseOneSimulationAccess(app);
    if (!access.token) {
      this.showRestriction(access.blocked);
      return;
    }

    if (this._orderToken !== access.token) {
      this._orderToken = access.token;
      this.setData({ order: null, stateConfirmed: false });
    }
    if (action === 'create' && (!this.data.stateConfirmed || this.data.order)) return;
    if (action === 'cancel' && (!this.data.stateConfirmed || this.data.order?.status !== 'waiting_pickup')) return;

    this._inFlight = true;
    this.setData({ pending: action, blockReason: '', blockedText: '', stateConfirmed: false, error: '' });
    try {
      const { result } = await wx.cloud.callFunction({
        name: 'phaseOneSimulationPg',
        config: { env: access.env },
        data: { action, token: access.token }
      });
      if (this._unloaded || !this.checkCurrentSession(app, access.token)) return;
      if (result?.code === 401) {
        app.logout('expired');
        this.showRestriction('login');
        return;
      }
      if (result?.code !== 0) {
        const message = Number.isInteger(result?.code) && ERROR_TEXT[result.code];
        this.setData({ error: message || '请求未完成，请刷新订单。' });
        return;
      }
      if (action === 'read' && result.data === null) {
        this.setData({ order: null, stateConfirmed: true });
        return;
      }

      const order = orderView(result.data, app);
      if (!order || (action === 'create' && order.status !== 'waiting_pickup') ||
          (action === 'cancel' && order.status !== 'cancelled')) {
        this.setData({ error: '返回的订单状态无法确认，请刷新订单。' });
        return;
      }
      this.setData({ order, stateConfirmed: true });
    } catch {
      if (!this._unloaded && this.checkCurrentSession(app, access.token)) {
        this.setData({ error: '请求暂未确认，请刷新订单。' });
      }
    } finally {
      this._inFlight = false;
      if (!this._unloaded) this.setData({ pending: '' });
    }
  },

  checkCurrentSession(app, requestToken) {
    const latest = readPhaseOneSimulationAccess(app);
    if (latest.token === requestToken) return true;
    if (!latest.token) {
      this.showRestriction(latest.blocked);
    } else {
      this._orderToken = latest.token;
      this.setData({ order: null, stateConfirmed: false, error: '登录状态已更新，请刷新订单。' });
    }
    return false;
  }
});
