'use strict';

const { ENV, createCashier } = require('./cashier');
const { notification } = require('./notifications');

const routes = { '/device-cashier/notify/payment': 'payment', '/device-cashier/notify/refund': 'refund' };
function response(statusCode) {
  return { mpserverlessComposedResponse: true, isBase64Encoded: false, statusCode, headers: { 'Content-Type': 'application/json' },
    body: statusCode === 204 ? '' : JSON.stringify({ code: 'FAIL', message: 'Notification not accepted' }) };
}
const publicMessages = { 400:'验收请求无效', 401:'请重新进行微信手机号登录', 403:'本步骤尚未开放，或当前账号未获授权',
  404:'未找到本次订单', 409:'订单状态不符，请刷新原单', 503:'服务暂不可用，请刷新原单' };
function createHandler(dependencies) {
  return async (input, platformContext) => {
    const event = input || {};
    if (['requestContext','httpMethod','headers','rawPath','path','body','isBase64Encoded'].some(k => k in event)) {
      const method = event.httpMethod || event.requestContext?.http?.method;
      const gatewayPath = event.path || event.rawPath || event.requestContext?.http?.path;
      // CloudBase removes the mapped /device-cashier/notify prefix before invoking an event function.
      const path = event.requestContext?.envId === ENV && ['/payment','/refund'].includes(gatewayPath)
        ? '/device-cashier/notify' + gatewayPath : gatewayPath;
      const kind = Object.hasOwn(routes, path) && routes[path];
      if (method !== 'POST' || !kind) return response(404);
      try {
        if (typeof event.body !== 'string' || event.body.length > 90000 || !event.headers ||
            (event.isBase64Encoded !== undefined && typeof event.isBase64Encoded !== 'boolean')) return response(400);
        const headers = {};
        for (const [name,value] of Object.entries(event.headers)) {
          const lower = name.toLowerCase();
          if (!lower.startsWith('wechatpay-')) continue;
          if (Object.hasOwn(headers,lower) || typeof value !== 'string') return response(400);
          headers[lower] = value;
        }
        const raw = Buffer.from(event.body, event.isBase64Encoded ? 'base64' : 'utf8');
        if (!raw.length || raw.length > 65536 || (event.isBase64Encoded && raw.toString('base64') !== event.body)) return response(400);
        await notification({ ...dependencies(), headers, raw, kind });
        return response(204);
      } catch (e) { return response(e.code === 400 || e.code === 409 ? 400 : 503); }
    }
    try {
      const data = await createCashier(dependencies()).handle(platformContext(), event);
      return { code: 0, data };
    } catch (e) {
      const code = Number.isInteger(e.code) && Object.hasOwn(publicMessages,e.code) ? e.code : 503;
      return { code, msg: publicMessages[code], ...(e.detail ? { detail:e.detail } : {}) };
    }
  };
}
module.exports = { createHandler };
