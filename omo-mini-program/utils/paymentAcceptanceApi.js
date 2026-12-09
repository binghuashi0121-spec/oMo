const { normalizeBridgeBody } = require('./bridgeApi');

const STAGING = 'omo-platform-staging-d5a30d0fd8f';
const SERVICE = 'payment-acceptance-staging';
const ROOT = '/payment/acceptance';

function isAcceptanceEnvironment(g) {
  return Boolean(g?.environmentReady && g.cloudEnvId === STAGING && ['develop', 'trial'].includes(g.envVersion));
}

async function checkout(operation, input = {}) {
  if (!isAcceptanceEnvironment(getApp()?.globalData) || typeof wx.cloud?.callFunction !== 'function') {
    throw new Error('支付验收服务不可用');
  }
  let timer;
  try {
    const response = await Promise.race([
      wx.cloud.callFunction({ name: 'paymentIdentity', config: { env: STAGING },
        data: { action: 'acceptancePayment', command: { operation, input } } }),
      new Promise((_, reject) => { timer = setTimeout(reject, 15000); })
    ]);
    return normalizeBridgeBody(response?.result);
  } catch {
    throw new Error('支付验收服务暂未响应，请刷新后重试');
  } finally { clearTimeout(timer); }
}

async function callPaymentAcceptance({ path, method = 'GET', data = {} }) {
  if (!isAcceptanceEnvironment(getApp()?.globalData)) throw new Error('此入口仅用于测试环境内部验收');
  if (path === ROOT + '/config' && method === 'GET') {
    if (typeof wx.cloud?.callContainer !== 'function') throw new Error('支付验收服务不可用');
    const config = await new Promise((resolve, reject) => wx.cloud.callContainer({
      config: { env: STAGING }, path: '/mqtt' + path, method, data,
      header: { 'X-WX-SERVICE': SERVICE, 'content-type': 'application/json', 'x-omo-acceptance-version': '2' },
      dataType: 'json', timeout: 15000,
      success: response => resolve(normalizeBridgeBody(response.data)), fail: reject
    }));
    if (config.code !== 'PAYMENT_IDENTITY_REQUIRED' &&
        (String(config.code) !== '0' || config.data?.enabled === false)) return config;
    // Only the signed channel can say the payer may access internal orders.
    return checkout('config');
  }
  if (path === ROOT + '/active' && method === 'GET') return checkout('active');
  if (path === ROOT + '/orders' && method === 'POST') return checkout('create', data);
  const match = typeof path === 'string' && /^\/payment\/acceptance\/orders\/(P[a-f0-9]{28})(\/retry|\/close|\?sync=1)?$/.exec(path);
  if (match) {
    const [, paymentId, suffix] = match;
    if (method === 'GET' && (!suffix || suffix === '?sync=1')) return checkout(suffix ? 'sync' : 'read', { paymentId });
    if (method === 'POST' && (suffix === '/retry' || suffix === '/close')) return checkout(suffix.slice(1), { paymentId });
  }
  throw new Error('验收请求无效');
}

const verifyCheckoutIdentity = () => checkout('preflight');
module.exports = { STAGING, isAcceptanceEnvironment, callPaymentAcceptance, verifyCheckoutIdentity };
