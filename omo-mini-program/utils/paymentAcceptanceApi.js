const { normalizeBridgeBody, paymentIdentityHeader } = require('./bridgeApi');

const STAGING = 'omo-platform-staging-d5a30d0fd8f';
const SERVICE = 'payment-acceptance-staging';

function isAcceptanceEnvironment(g) {
  return Boolean(g?.environmentReady && g.cloudEnvId === STAGING && ['develop', 'trial'].includes(g.envVersion));
}

async function callPaymentAcceptance({ path, method = 'GET', data = {} }) {
  if (!isAcceptanceEnvironment(getApp()?.globalData) || !path.startsWith('/payment/acceptance/')) {
    throw new Error('此入口仅用于测试环境内部验收');
  }
  if (typeof wx.cloud?.callContainer !== 'function') throw new Error('支付验收服务不可用');
  const send = identityHeaders => new Promise((resolve, reject) => {
    wx.cloud.callContainer({
      config: { env: STAGING },
      path: `/mqtt${path}`,
      method,
      data,
      header: { 'X-WX-SERVICE': SERVICE, 'content-type': 'application/json', 'x-omo-acceptance-version': '2', ...identityHeaders },
      dataType: 'json',
      timeout: 15000,
      success: response => resolve(normalizeBridgeBody(response.data)),
      fail: reject
    });
  });
  if (path === '/payment/acceptance/config') {
    const config = await send({});
    if (config.code !== 'PAYMENT_IDENTITY_REQUIRED') return config;
  }
  return send(await paymentIdentityHeader(true));
}

module.exports = { STAGING, isAcceptanceEnvironment, callPaymentAcceptance };
