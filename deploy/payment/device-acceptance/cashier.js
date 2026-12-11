'use strict';

const { createHash } = require('node:crypto');
const APP = 'wx5a2a75a6b09155e7';
const ENV = 'omo-new-staging-d8fzvpuu8a129872';
const CAMPAIGN = 'device-cashier-20261211-v1';
const ORDERS = 'payment_orders', REFUNDS = 'payment_refunds';
const hash = value => createHash('sha256').update(value).digest('hex');
const key = (value, length = 24) => hash(value).slice(0, length);
const fail = (code, detail) => { throw Object.assign(new Error(detail), { code, detail }); };
const purposes = ['cancel', 'pay'];

function ids(mch, purpose) {
  if (!purposes.includes(purpose)) fail(400, 'INVALID_PURPOSE');
  const order = key([ENV, APP, mch, CAMPAIGN, purpose].join('|'));
  const refund = key('refund|' + order);
  return { order, refund, trade: 'OC' + order, refundNo: 'OR' + refund };
}
function checkConfig(env, provider) {
  if (env.DEVICE_CASHIER_ENV_ID !== ENV || env.WECHAT_APP_ID !== APP ||
      !/^[a-f0-9]{24}$/.test(env.DEVICE_CASHIER_TESTER_ID || '') ||
      !provider.enabled || provider.appId !== APP || !/^\d{6,20}$/.test(provider.mchId) ||
      !provider.mchId.endsWith('7396') || provider.mchId !== env.WECHAT_PAY_MCH_ID) fail(503, 'CASHIER_CONFIG_INVALID');
}

async function authenticate(store, context, token, tester, now) {
  const openid = context?.OPENID;
  if (context?.APPID !== APP || context?.ENV !== ENV || !/^[\w-]{6,128}$/.test(openid || '') ||
      !/^session_[a-f0-9]{64}$/.test(token || '')) fail(401, 'LOGIN_REQUIRED');
  const uid = key(JSON.stringify([APP, openid]));
  if (uid !== tester) fail(403, 'TESTER_ONLY');
  const session = await store.get('Session', uid), user = await store.get('User', uid);
  if (session?.userId !== uid || session.openid !== openid || session.appId !== APP || session.authSource !== 'wechat_phone' ||
      session.tokenHash !== hash(token) || !(new Date(session.expireTime).getTime() > now) ||
      user?.appId !== APP || user.openid !== openid || user.status !== 'active') fail(401, 'LOGIN_REQUIRED');
  return { uid, openid };
}

function validateOrder(p, env, purpose, merchant) {
  const fixed = ids(merchant, purpose);
  if (!p || p.outTradeNo !== fixed.trade || p.devicePurpose !== purpose || p.kind !== 'payment_acceptance' ||
      p.provider !== 'wechat' || p.campaignId !== CAMPAIGN || p.scenicAreaId !== 'payment_acceptance' ||
      p.appId !== APP || p.mchId !== merchant || p.amountFen !== 100 || p.currency !== 'CNY' ||
      p.userId !== env.DEVICE_CASHIER_TESTER_ID || !p.openid || key(JSON.stringify([APP, p.openid])) !== p.userId) {
    fail(409, 'ORDER_MISMATCH');
  }
  return p;
}
function checkRemote(p, r) {
  if (!r || r.appid !== APP || r.mchid !== p.mchId || r.out_trade_no !== p.outTradeNo ||
      (r.trade_type !== undefined && r.trade_type !== 'JSAPI') || (r.payer?.openid !== undefined && r.payer.openid !== p.openid) ||
      (r.amount !== undefined && (r.amount.total !== 100 || r.amount.currency !== 'CNY'))) fail(409, 'REMOTE_ORDER_MISMATCH');
}
function createCashier({ store, provider, env, clock = Date.now }) {
  checkConfig(env, provider);
  const merchant = provider.mchId;
  const enabled = purpose => env[purpose === 'pay' ? 'DEVICE_CASHIER_PAY_ENABLED' : 'DEVICE_CASHIER_CANCEL_ENABLED'] === 'true' &&
    clock() < Date.parse(env.DEVICE_CASHIER_EXPIRES_AT);
  async function load(tx, purpose) {
    const p = await tx.get(ORDERS, ids(merchant, purpose).order);
    return p && validateOrder(p, env, purpose, merchant);
  }
  function view(purpose, p, allowed, expose = false) {
    const canPrepare = allowed && (!p || (p.status === 'pending' && !p.closeRequestedAt && clock() < p.expiresAt));
    const data = { purpose, outTradeNo: p?.outTradeNo || '', status: p?.status || 'empty', amountFen: 100,
      refundStatus: p?.refundStatus || null, notificationReceived: Boolean(p?.paymentNotifiedAt), prepareEnabled: canPrepare };
    if (expose && canPrepare && p?.devicePrepayId) data.clientPayment = provider.buildClientPayment(p.devicePrepayId);
    return data;
  }
  async function handle(context, event) {
    const identity = await authenticate(store, context, event?.token, env.DEVICE_CASHIER_TESTER_ID, clock());
    const { purpose, action } = event;
    if (!purposes.includes(purpose) || !['status', 'prepare', 'close'].includes(action) ||
        Object.keys(event).some(k => !['purpose','action','token','userInfo'].includes(k))) fail(400, 'INVALID_ACTION');
    if (action === 'close' && purpose !== 'cancel') fail(400, 'INVALID_CLOSE_PURPOSE');
    const fixed = ids(merchant, purpose);
    // Read the preceding cancellation and claim the single order atomically.
    let { p, allowed } = await store.transaction(async tx => {
      const prior = purpose === 'pay' ? await load(tx, 'cancel') : null;
      const allowed = enabled(purpose) && (purpose !== 'pay' || prior?.status === 'closed' && Boolean(prior.closedConfirmedAt));
      let p = await load(tx, purpose);
      if (action === 'prepare') {
        if (!allowed) fail(403, 'PREPARE_DISABLED');
        if (p && (p.status !== 'pending' || p.closeRequestedAt || clock() >= p.expiresAt)) fail(409, 'ORDER_NOT_PAYABLE');
        if (!p) {
          const date = new Date(clock());
          p = { provider: 'wechat', kind: 'payment_acceptance', campaignId: CAMPAIGN, devicePurpose: purpose,
            outTradeNo: fixed.trade, status: 'pending', scenicAreaId: 'payment_acceptance', appId: APP, mchId: merchant,
            currency: 'CNY', amountFen: 100, userId: identity.uid, openid: identity.openid, createdAt: date, updatedAt: date,
            expiresAt: Math.min(clock()+2*3600000, Date.parse(env.DEVICE_CASHIER_EXPIRES_AT)), nextAttemptAt: Number.MAX_SAFE_INTEGER };
          // WeChat requires sufficient time between submission and expiration.
          if (p.expiresAt - clock() < 65000) fail(403, 'PREPARE_WINDOW_ENDING');
          await tx.set(ORDERS, fixed.order, p);
        }
      }
      if (action === 'close' && p?.status === 'pending' && !p.closeRequestedAt) {
        await tx.update(ORDERS, fixed.order, { closeRequestedAt: new Date(clock()) });
      }
      return { p, allowed };
    });
    if (action === 'status') return view(purpose, p, allowed);
    if (action === 'close') {
      if (!p) fail(404, 'ORDER_NOT_FOUND');
      if (p.status === 'closed') return view(purpose, p, false);
      if (p.status !== 'pending') fail(409, 'ORDER_NOT_UNPAID');
      const current = await provider.queryPayment(fixed.trade);
      checkRemote(p, current);
      if (current.trade_state === 'NOTPAY') {
        try { await provider.closePayment(fixed.trade); } catch { /* Always reconcile the same order before considering it closed. */ }
      } else if (current.trade_state !== 'CLOSED') fail(409, 'ORDER_NOT_UNPAID');
      const closed = await provider.queryPayment(fixed.trade);
      checkRemote(p, closed);
      if (closed.trade_state !== 'CLOSED') fail(409, 'CLOSE_UNCONFIRMED');
      p = await store.transaction(async tx => {
        const latest = await load(tx, purpose);
        if (!latest || !['pending','closed'].includes(latest.status)) fail(409, 'CLOSE_CONFLICT');
        if (latest.status === 'closed') return latest;
        const date = new Date(clock()), patch = { status: 'closed', closedConfirmedAt: date, updatedAt: date };
        await tx.update(ORDERS, fixed.order, patch);
        return { ...latest, ...patch };
      });
      return view(purpose, p, false);
    }
    if (!p.devicePrepayId) {
      const response = await provider.createJsapi({ outTradeNo: fixed.trade, openid: identity.openid, amountFen: 100,
        description: purpose === 'cancel' ? '鸥眸收银台取消验收（请点取消）' : '鸥眸支付验收（1元，核对后退款）', expiresAt: p.expiresAt });
      if (!/^\w{1,128}$/.test(response.prepay_id || '')) fail(503, 'PREPAY_UNCONFIRMED');
      p = await store.transaction(async tx => {
        const latest = await load(tx, purpose);
        if (latest?.status !== 'pending' || latest.closeRequestedAt || !enabled(purpose) || clock() >= latest.expiresAt) fail(409, 'ORDER_NOT_PAYABLE');
        if (latest.devicePrepayId) return latest;
        await tx.update(ORDERS, fixed.order, { devicePrepayId: response.prepay_id, updatedAt: new Date(clock()) });
        return { ...latest, devicePrepayId: response.prepay_id };
      });
    }
    return view(purpose, p, allowed, true);
  }
  return { handle };
}
module.exports = { APP, ENV, CAMPAIGN, ORDERS, REFUNDS, key, ids, checkConfig, checkRemote, validateOrder, createCashier, fail };
