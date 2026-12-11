const { readPhaseOneSimulationAccess } = require('../../utils/phaseOneSimulationPreview');

const FUNCTION = 'deviceCashierAcceptance';
const PURPOSES = ['cancel', 'pay'];
const STATUS = { empty: '未创建', pending: '待确认支付结果', closed: '已关闭', success: '已支付' };
const REFUND = { requested: '已申请退款', processing: '退款中', success: '微信已完成退款', closed: '退款已关闭', failed: '退款待核对' };
const BLOCKED = {
  login: '请返回首页，完成微信手机号登录。',
  verification: '请返回首页，完成目标库身份核验后再进入。',
  build: '请使用鸥眸景区共享车的开发预览。'
};
const SERVICE_ERROR = {
  400: '订单参数未通过校验，请刷新。',
  403: '当前测试账号或这笔订单尚未获准操作。',
  404: '未找到本次验收单，请刷新。',
  409: '订单状态已变化，请刷新核对。',
  503: '服务暂未就绪，请稍后刷新。'
};

function orderView(raw, purpose) {
  if (!raw || raw.purpose !== purpose || raw.amountFen !== 100 ||
      !Object.prototype.hasOwnProperty.call(STATUS, raw.status) ||
      (raw.status !== 'empty' && !/^[a-zA-Z0-9_-]{1,32}$/.test(raw.outTradeNo || ''))) {
    throw new Error('订单信息未通过校验，请刷新。');
  }
  return {
    outTradeNo: raw.outTradeNo || '', status: raw.status, statusText: STATUS[raw.status],
    refundText: raw.refundStatus ? (REFUND[raw.refundStatus] || '退款状态待核对') : '',
    received: raw.notificationReceived === true, prepareEnabled: raw.prepareEnabled === true
  };
}

function openCashier(fields) {
  if (fields?.signType !== 'RSA' || !/^\d{10}$/.test(fields.timeStamp || '') ||
      !/^[\w-]{1,64}$/.test(fields.nonceStr || '') || !/^prepay_id=[\w-]{1,128}$/.test(fields.package || '') ||
      typeof fields.paySign !== 'string' || !/^[A-Za-z0-9+/]+=*$/.test(fields.paySign)) {
    throw new Error('收银台参数未通过校验，请刷新。');
  }
  const { timeStamp, nonceStr, signType, paySign } = fields;
  return new Promise(resolve => wx.requestPayment({
    timeStamp, nonceStr, package: fields.package, signType, paySign,
    success: () => resolve('completed'),
    fail: error => resolve(error?.errMsg?.trim() === 'requestPayment:fail cancel' ? 'cancelled' : 'unknown')
  }));
}

Page({
  data: { cancel: null, pay: null, confirmed: false, busy: false, blockReason: '', message: '', awaitingPaidOrder: '' },

  onShow() { return this.refresh(); },
  onUnload() { this._unloaded = true; },
  backToLogin() { wx.reLaunch({ url: '/pages/shouye2/shouye2?promptLogin=1' }); },
  refresh() { return this.withSession(token => this.readBoth(token)); },
  openCancelCashier() { return this.prepare('cancel'); },
  openPayCashier() { return this.prepare('pay'); },
  closeUnpaid() {
    if (!this.data.confirmed || this.data.cancel?.status !== 'pending') return;
    return this.withSession(async token => {
      await this.call('close', 'cancel', token);
      await this.readBoth(token);
    });
  },

  async withSession(operation) {
    if (this._busy || this._unloaded) return;
    this._busy = true;
    const access = readPhaseOneSimulationAccess(getApp());
    try {
      if (!access.token) {
        this.setData({ cancel: null, pay: null, confirmed: false, blockReason: access.blocked, message: BLOCKED[access.blocked] });
        return;
      }
      this.setData({ busy: true, message: '', blockReason: '' });
      await operation(access.token);
    } catch (error) {
      if (!this._unloaded) {
        const current = readPhaseOneSimulationAccess(getApp());
        this.setData({
          confirmed: false, message: current.token === access.token ? (error.uiMessage || '请求结果未确认，请刷新订单。') :
            (BLOCKED[current.blocked] || '登录状态已更新，请刷新。'),
          blockReason: current.blocked || '', cancel: null, pay: null
        });
      }
    } finally {
      this._busy = false;
      if (!this._unloaded) this.setData({ busy: false });
    }
  },

  requireSession(token) {
    if (this._unloaded || readPhaseOneSimulationAccess(getApp()).token !== token) {
      throw new Error('SESSION_CHANGED');
    }
  },

  async call(action, purpose, token) {
    this.requireSession(token);
    const { result } = await wx.cloud.callFunction({
      name: FUNCTION, config: { env: getApp().globalData.cloudEnvId }, data: { action, purpose, token }
    });
    this.requireSession(token);
    if (result?.code === 401) getApp().logout('expired');
    if (result?.code !== 0) throw Object.assign(new Error('SERVICE'), { uiMessage: SERVICE_ERROR[result?.code] });
    return result.data;
  },

  async readBoth(token) {
    const [cancel, pay] = await Promise.all(PURPOSES.map(async purpose => orderView(await this.call('status', purpose, token), purpose)));
    this.requireSession(token);
    this.setData({ cancel, pay, confirmed: true, awaitingPaidOrder: wx.getStorageSync('omoDeviceCashierAwaiting') || '' });
  },

  prepare(purpose) {
    const order = this.data[purpose];
    if (!this.data.confirmed || !order?.prepareEnabled || !['empty', 'pending'].includes(order.status)) return;
    if (purpose === 'pay' && (this.data.cancel?.status !== 'closed' ||
        (order.outTradeNo && this.data.awaitingPaidOrder === order.outTradeNo))) return;
    return this.withSession(async token => {
      const raw = await this.call('prepare', purpose, token);
      const prepared = orderView(raw, purpose);
      if (prepared.status !== 'pending') {
        await this.readBoth(token);
        return;
      }
      if (order.outTradeNo && order.outTradeNo !== prepared.outTradeNo) throw new Error('ORDER_CHANGED');
      const outcome = await openCashier(raw.clientPayment);
      this.requireSession(token);
      let message;
      if (outcome === 'cancelled' && purpose === 'cancel') {
        await this.call('close', 'cancel', token);
        message = '已请求关单，请核对下方服务端状态。';
      } else if (outcome === 'cancelled') {
        message = '已退出收银台。继续付款时将使用原订单。';
      } else if (outcome === 'completed') {
        if (purpose === 'pay') wx.setStorageSync('omoDeviceCashierAwaiting', prepared.outTradeNo);
        message = purpose === 'pay' ? '请核对服务端的支付通知及 Web 实收记录。' : '第一笔收银台返回支付成功，请停止并核对微信账单。';
      } else {
        message = '收银台结果未确认。请先核对微信账单并刷新原单。';
      }
      await this.readBoth(token);
      this.setData({ message });
    });
  }
});
