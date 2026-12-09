const { isReservedSimulationVehicleId } = require('./simulationContext');

let paymentIdentityCache = null;
async function paymentIdentityHeader(mandatory) {
  const env = getContainerEnv();
  if (!getApp()?.globalData?.environmentReady || !env) {
    if (mandatory) throw new Error('支付环境尚未准备好');
    return {};
  }
  if (paymentIdentityCache?.env === env && paymentIdentityCache.expiresAt > Date.now() + 30000) return { 'x-omo-payment-token': paymentIdentityCache.token };
  try {
    if (typeof wx.cloud?.callFunction !== 'function') throw new Error('支付身份服务不可用');
    const response = await wx.cloud.callFunction({ name: 'paymentIdentity', config: { env } });
    const data = response?.result?.data;
    if (response?.result?.code !== 0 || !data?.token || !(data.expiresAt > Date.now())) throw new Error('支付身份尚未配置，请联系客服');
    paymentIdentityCache = { env, token: data.token, expiresAt: data.expiresAt };
    return { 'x-omo-payment-token': data.token };
  } catch (error) {
    if (mandatory) throw new Error('支付身份未确认，请稍后重试或联系客服');
    return {}; // Existing demo/read-only staging still works before this new function is deployed.
  }
}

function getContainerEnv() {
  const app = getApp();
  return app && app.globalData ? app.globalData.cloudEnvId : undefined;
}

function buildContainerPath(path) {
  const app = getApp();
  if (app && typeof app.buildContainerPath === 'function') {
    return app.buildContainerPath(path);
  }
  const normalizedPath = String(path || '').startsWith('/') ? path : `/${path || ''}`;
  return normalizedPath;
}

function buildContainerHeaders(header = {}) {
  const app = getApp();
  if (app && typeof app.buildContainerHeaders === 'function') {
    return app.buildContainerHeaders(header);
  }

  return { ...header };
}

function normalizeBridgeBody(raw) {
  let payload = raw;

  if (typeof payload === 'string') {
    const text = payload.trim();
    if (!text) {
      return { code: 500, msg: 'Empty bridge response', data: { responseType: 'string' } };
    }
    try {
      payload = JSON.parse(text);
    } catch (error) {
      return {
        code: 500,
        msg: 'Invalid bridge response',
        data: {
          responseType: 'string',
          responsePreview: text.slice(0, 300)
        }
      };
    }
  }
  
  // Handle wx.cloud.callContainer response wrapping
  if (payload && typeof payload === 'object' && payload.data && typeof payload.data === 'object' &&
      payload.data.code !== undefined && !Array.isArray(payload.data)) {
    payload = payload.data;
  }

  if (!payload || typeof payload !== 'object') {
    return { code: 500, msg: 'Invalid bridge response', data: null };
  }

  // Check for standard response with code field
  if (Object.prototype.hasOwnProperty.call(payload, 'code')) {
    return Object.assign({ msg: payload.msg || 'unknown' }, payload);
  }

  // Check for ok/message structure
  if (Object.prototype.hasOwnProperty.call(payload, 'ok')) {
    if (payload.ok) {
      return {
        code: 0,
        msg: payload.message || 'ok',
        data: payload.data,
        requestId: payload.requestId
      };
    }

    return {
      code: payload.code || 500,
      msg: payload.message || 'request failed',
      data: payload.data,
      requestId: payload.requestId
    };
  }

  // If still no standard structure, wrap it
  return {
    code: 500,
    msg: 'Unexpected response structure',
    data: payload
  };
}

async function callBridge(options = {}) {
  const {
    path,
    method = 'GET',
    data = {},
    header = {},
    timeout = 15000
  } = options;

  let storedTrip = null;
  try { storedTrip = wx.getStorageSync('currentTripInfo'); } catch {}
  const phaseOne = getContainerEnv() === 'omo-new-staging-d8fzvpuu8a129872';
  let phaseOneToken = '';
  if (phaseOne) try { phaseOneToken = wx.getStorageSync('token'); } catch {}
  const financial = String(path || '').startsWith('/payment/') && path !== '/payment/config';
  const realTripOperation = storedTrip?.paymentProvider === 'wechat' && (String(path || '').startsWith('/trip/') || path === '/sendCommand' || path === '/vehicleStatus');
  const tripOperation = ['/trip/start', '/trip/end', '/trip/cancel', '/trip/runtime', '/sendCommand', '/vehicleStatus'].includes(path);
  const simulation = isReservedSimulationVehicleId(data?.ugvID) || isReservedSimulationVehicleId(storedTrip?.ugvID);
  const readTrip = ['/trip/active', '/trip/detail', '/trips/completed'].includes(path);
  const identityHeaders = phaseOne && /^session_[a-f0-9]{64}$/.test(phaseOneToken || '')
    ? { 'x-omo-phase1-session': phaseOneToken }
    : !phaseOne && (financial || realTripOperation || readTrip || (tripOperation && !simulation))
      ? await paymentIdentityHeader(financial || realTripOperation) : {};

  return new Promise((resolve, reject) => {
    const app = getApp();
    if (!app || !app.globalData || !app.globalData.environmentReady) {
      reject(new Error((app && app.globalData && app.globalData.environmentError) || 'environment unavailable'));
      return;
    }
    if (!wx.cloud || !wx.cloud.callContainer) {
      reject(new Error('bridge unavailable'));
      return;
    }

    wx.cloud.callContainer({
      config: { env: getContainerEnv() },
      path: buildContainerPath(path),
      method,
      data,
      header: buildContainerHeaders({
        'content-type': 'application/json',
        ...header,
        ...identityHeaders
      }),
      dataType: 'json',
      timeout,
      success: (res) => {
        const hasData = res && Object.prototype.hasOwnProperty.call(res, 'data');
        const rawBody = hasData ? res.data : res;
        const result = normalizeBridgeBody(rawBody);
        if (result.code === 500 && /bridge response/i.test(result.msg || '')) {
          console.error('[bridgeApi] invalid response', {
            statusCode: res && res.statusCode,
            errMsg: res && res.errMsg,
            diagnostics: result.data
          });
        }
        if (result.code === 'PAYMENT_IDENTITY_REQUIRED' && !options._paymentIdentityRetried && (financial || realTripOperation || readTrip || tripOperation)) {
          paymentIdentityCache = null;
          resolve(callBridge({ ...options, _paymentIdentityRetried: true }));
          return;
        }
        resolve(result);
      },
      fail: (err) => {
        reject(err);
      }
    });
  });
}

function isBridgeSuccess(result) {
  if (!result) return false;
  const code = result.code;
  return code === 0 || code === '0';
}

module.exports = {
  paymentIdentityHeader,
  getContainerEnv,
  buildContainerPath,
  buildContainerHeaders,
  normalizeBridgeBody,
  callBridge,
  isBridgeSuccess
};
