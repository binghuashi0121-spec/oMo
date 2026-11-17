const { STAGING, isAcceptanceEnvironment, callPaymentAcceptance } = require('../../utils/paymentAcceptanceApi');
const { createAcceptanceFlow } = require('../../utils/paymentAcceptanceFlow');
const { paymentStatusText } = require('../../utils/paymentFlow');
const IDENTITY_BASE = '/payment/acceptance/identity-preparations';
const IDENTITY_STORAGE_KEY = `payment_acceptance_identity:${STAGING}`;
const PREPARATION_REFERENCE = /^I[a-f0-9]{28}$/;

async function identityPreparationRequest(path, method = 'GET', data = {}) {
  const result = await callPaymentAcceptance({ path, method, data });
  if (String(result?.code) !== '0') throw new Error(result?.msg || '身份准备暂未完成，请稍后刷新');
  const preparation = result.data;
  if (!preparation || !PREPARATION_REFERENCE.test(preparation.preparationRef || '') ||
      !['pending', 'confirmed', 'expired'].includes(preparation.status) ||
      !Number.isFinite(Date.parse(preparation.expiresAt))) {
    throw new Error('身份准备结果未确认，请稍后刷新');
  }
  return { preparationRef: preparation.preparationRef, status: preparation.status, expiresAt: preparation.expiresAt };
}

function identityStatusText(preparation) {
  if (preparation.status === 'confirmed') return '身份核对已完成';
  if (preparation.status === 'expired') return '本次身份准备已过期，请联系负责人重新开放';
  return '身份已准备，等待负责人核对';
}

Page({
  data: { available: false, enabled: false, busy: false, payment: null, amountFen: null, amountText: '', maximumTotalText: '', message: '正在确认验收权限',
    identityPreparationEnabled: false, identityPreparation: null, identityMessage: '' },
  onLoad() {
    const g = getApp().globalData;
    if (!isAcceptanceEnvironment(g)) {
      this.setData({ message: '此入口仅用于测试环境内部验收' }); return;
    }
    this.setData({ available: true });
    let saved;
    try { saved = wx.getStorageSync(IDENTITY_STORAGE_KEY); } catch (_) { /* A new preparation can recover the reference. */ }
    if (saved && typeof saved.preparationRef === 'string' && PREPARATION_REFERENCE.test(saved.preparationRef) &&
        typeof saved.sessionRef === 'string' && saved.sessionRef.length <= 160) {
      this.identityReference = saved;
    }
    const key = `payment_acceptance_key:${STAGING}`;
    this.flow = createAcceptanceFlow({ callBridge: callPaymentAcceptance,
      loadKey: () => wx.getStorageSync(key), saveKey: value => wx.setStorageSync(key, value),
      requestPayment: data => new Promise((resolve, reject) => wx.requestPayment({ ...data, success: resolve, fail: reject })) });
  },
  onShow() { if (this.flow) this.refresh(); },
  async run(action, { allowClosed = false } = {}) {
    if (this.data.busy) return;
    this.setData({ busy: true });
    try {
      const payment = await action();
      if (allowClosed && !this.data.enabled) {
        this.setData({ payment: null, message: '收款未开启' });
        return;
      }
      this.flow.markReceipt(payment);
      this.setData({ payment, message: payment ? (payment.status === 'closed' ? '支付已关闭，未提供用车服务' : paymentStatusText(payment)) : '尚无验收订单' });
    } catch (err) { this.setData({ message: err.message || '请稍后重新查询' }); }
    finally { this.setData({ busy: false }); }
  },
  async refresh() {
    await this.run(async () => {
      this.identitySessionRef = '';
      this.setData({ enabled: false, identityPreparationEnabled: false, identityPreparation: null,
        identityMessage: this.identityReference ? '正在确认本人的验收身份' : '' });
      let config;
      try {
        config = await this.flow.config();
      } catch (err) {
        this.setData({ identityMessage: '身份状态本次未确认，请稍后刷新' });
        throw err;
      }
      await this.refreshIdentityPreparation(config?.identityPreparation);
      if (config?.enabled !== true) return null;
      if (![100, 20000].includes(config.amountFen) || config.maximumOrders !== 2 || config.maximumTotalFen !== config.amountFen * 2) {
        throw new Error('验收额度未确认，请联系验收负责人');
      }
      this.setData({ enabled: true, amountFen: config.amountFen, amountText: String(config.amountFen / 100), maximumTotalText: String(config.maximumTotalFen / 100) });
      return this.flow.recover();
    }, { allowClosed: true });
  },
  async refreshIdentityPreparation(config) {
    const sessionRef = typeof config?.sessionRef === 'string' ? config.sessionRef : '';
    const enabled = config?.enabled === true && Boolean(sessionRef) && Date.parse(config.expiresAt) > Date.now();
    this.identitySessionRef = sessionRef;
    this.setData({ identityPreparationEnabled: enabled });
    if (sessionRef && this.identityReference && this.identityReference.sessionRef !== sessionRef) {
      this.identityReference = null;
      try { wx.setStorageSync(IDENTITY_STORAGE_KEY, ''); } catch (_) { /* The new window still replaces the in-memory reference. */ }
      this.setData({ identityPreparation: null });
    }
    if (!this.identityReference) {
      this.setData({ identityPreparation: null, identityMessage: enabled ? '请使用本人的微信准备验收身份。' : '' });
      return;
    }
    try {
      const preparation = await identityPreparationRequest(`${IDENTITY_BASE}/${encodeURIComponent(this.identityReference.preparationRef)}`);
      this.setData({ identityPreparation: preparation, identityMessage: identityStatusText(preparation) });
    } catch (err) {
      this.setData({ identityPreparation: null, identityMessage: err.message || '身份准备状态暂未确认，请稍后刷新' });
    }
  },
  async prepareIdentity() {
    if (!this.flow || !this.data.available || this.data.busy || !this.data.identityPreparationEnabled) return;
    const sessionRef = this.identitySessionRef;
    this.setData({ busy: true });
    try {
      const preparation = await identityPreparationRequest(IDENTITY_BASE, 'POST', { sessionRef });
      this.identityReference = { preparationRef: preparation.preparationRef, sessionRef };
      this.setData({ identityPreparation: preparation, identityMessage: identityStatusText(preparation) });
      try {
        wx.setStorageSync(IDENTITY_STORAGE_KEY, this.identityReference);
      } catch (_) {
        this.setData({ identityMessage: '核对编号已生成，请先复制保存。' });
      }
    } catch (err) {
      this.setData({ identityMessage: err.message || '身份准备暂未完成，请稍后刷新' });
    } finally {
      this.setData({ busy: false });
    }
  },
  copyPreparationRef() {
    const preparationRef = this.data.identityPreparation?.preparationRef;
    if (!PREPARATION_REFERENCE.test(preparationRef || '')) return;
    wx.setClipboardData({ data: preparationRef,
      success: () => wx.showToast({ title: '核对编号已复制', icon: 'none' }),
      fail: () => this.setData({ identityMessage: '复制失败，请手动记录核对编号' }) });
  },
  pay() {
    if (!this.flow || this.data.busy || !this.data.enabled) return;
    const amountFen = this.data.amountFen;
    wx.showModal({ title: '真实资金验收', content: `将调起${amountFen / 100}元真实付款，确认后自动申请全额退款，不提供用车服务。本次最多两笔，累计${this.data.maximumTotalText}元，仅在专项授权范围内操作。`,
      confirmText: '继续付款', success: result => { if (result.confirm) this.run(() => this.flow.pay(amountFen)); } });
  },
  cancel() { if (this.flow && this.data.enabled) this.run(() => this.flow.cancel()); }
});
