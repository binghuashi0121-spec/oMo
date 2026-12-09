const cloudbase = require('@cloudbase/node-sdk');
const { createHmac, randomBytes } = require('node:crypto');
const checkout = require('./checkout-protocol');
const STAGING_ENV = 'omo-platform-staging-d5a30d0fd8f';
const APP_ID = 'wx6443442c17eb3220';
const OPENID = /^[A-Za-z0-9_-]{6,128}$/;
const SESSION_REF = /^[A-Za-z0-9][A-Za-z0-9_./:-]{7,159}$/;
const PREPARATION_REF = /^I[a-f0-9]{28}$/;
const RPC_HOST = /^payment-acceptance-staging-[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.sh\.run\.tcloudbase\.com$/;
const preparationErrors = {
  PAYMENT_IDENTITY_PREPARATION_DISABLED: '身份准备窗口尚未开启或已经结束',
  PAYMENT_IDENTITY_PREPARATION_INVALID_INPUT: '身份准备窗口不匹配，请刷新后重试',
  PAYMENT_IDENTITY_PREPARATION_NOT_FOUND: '身份准备记录不存在',
  PAYMENT_IDENTITY_PREPARATION_CONFLICT: '身份准备记录已变化，请联系验收负责人',
  PAYMENT_IDENTITY_PREPARATION_RETRY: '身份准备状态暂未确认，请稍后重试'
};
const unavailable = (msg = '支付身份未确认') => ({ code: 'PAYMENT_IDENTITY_UNAVAILABLE', msg });
const retry = () => ({
  code: 'PAYMENT_IDENTITY_PREPARATION_RETRY', msg: preparationErrors.PAYMENT_IDENTITY_PREPARATION_RETRY
});

function readKey(encoded) {
  if (typeof encoded !== 'string' || encoded.length !== 44) return null;
  const key = Buffer.from(encoded, 'base64');
  return key.length === 32 && key.toString('base64') === encoded ? key : null;
}

function fixedRpcUrl(url, path = '/mqtt/payment/acceptance/identity-rpc') {
  if (typeof url !== 'string' || url.length > 180) return null;
  try {
    const parsed = new URL(url);
    return RPC_HOST.test(parsed.hostname) && parsed.hostname.split('.')[0].length <= 63 &&
      url === 'https://' + parsed.hostname + path ? url : null;
  } catch { return null; }
}

async function sendCheckout(command, identity, settings, request) {
  const retry = { code: 'PAYMENT_RETRY', msg: '验收请求暂未完成，请稍后查询' };
  if (!checkout.fields(command, ['operation', 'input'])) return { code: 'PAYMENT_INVALID_INPUT', msg: '验收请求无效' };
  const { operation } = command;
  const input = checkout.inputFor(operation, command.input);
  if (!input) return { code: 'PAYMENT_INVALID_INPUT', msg: '验收请求无效' };
  const key = checkout.readKey(settings.PAYMENT_ACCEPTANCE_CHECKOUT_HMAC_KEY,
    settings.PAYMENT_IDENTITY_HMAC_KEY, settings.PAYMENT_IDENTITY_PREPARATION_HMAC_KEY);
  const url = fixedRpcUrl(settings.PAYMENT_ACCEPTANCE_CHECKOUT_RPC_URL, checkout.PATH);
  if (!key || !url || !checkout.ACCOUNT.test(identity.openid)) return unavailable();
  const proof = checkout.sign({ ...identity, operation, input }, key);
  try {
    const response = await request(url, { method: 'POST', redirect: 'error',
      signal: AbortSignal.timeout(operation === 'preflight' ? 4000 : 9000), headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ proof, input }) });
    const body = await response.json();
    if (response.ok && body?.code === 0 && Object.hasOwn(body, 'data')) {
      if (operation === 'preflight') return body.data?.verified === true ? { code: 0, data: { verified: true } } : retry;
      return { code: 0, data: body.data };
    }
    return [401, 409, 503].includes(response.status) && /^PAYMENT_[A-Z_]+$/.test(body?.code || '') &&
      typeof body?.msg === 'string' && body.msg.length < 64 ? { code: body.code, msg: body.msg } : retry;
  } catch { return retry; }
}

function signedPayload(claims, key) {
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${payload}.${createHmac('sha256', key).update(payload).digest('base64url')}`;
}

function preparationResult(body, httpOk, op, ref) {
  if (!httpOk || body?.code !== 0) {
    const code = body?.code;
    return typeof code === 'string' && Object.hasOwn(preparationErrors, code)
      ? { code, msg: preparationErrors[code] } : retry();
  }
  const data = body.data;
  if (!data || typeof data.preparationRef !== 'string' || !PREPARATION_REF.test(data.preparationRef) ||
      (op === 'read' && data.preparationRef !== ref) ||
      !['pending', 'confirmed', 'expired'].includes(data.status) ||
      typeof data.expiresAt !== 'string' || data.expiresAt.length > 40 ||
      !Number.isFinite(Date.parse(data.expiresAt))) return retry();
  return { code: 0, data: { preparationRef: data.preparationRef, status: data.status,
    expiresAt: new Date(data.expiresAt).toISOString() } };
}

function createHandler({ settings = process.env, parseContext = cloudbase.parseContext,
  request = (...args) => globalThis.fetch(...args), now = Date.now,
  logRejection = reason => console.info(`omo_payment_identity_rpc_rejected_v1:${reason}`) } = {}) {
  return async function main(event, invocationContext) {
    function reject(reason, msg) {
      if (settings.PAYMENT_ENV_ID === STAGING_ENV && settings.PAYMENT_APP_ID === APP_ID &&
          (event?.action === 'prepareIdentity' || event?.action === 'readIdentity')) {
        try { logRejection(reason); } catch { /* Diagnostic output cannot change the auth decision. */ }
      }
      return unavailable(msg);
    }
    // Always use this invocation, never values supplied by the client or a reused process.
    let parsed;
    try { parsed = parseContext(invocationContext); } catch { return reject('context_parse'); }
    const invocation = parsed?.environment || parsed?.environ || {};
    const openid = invocation.WX_OPENID;
    const env = settings.PAYMENT_ENV_ID;
    const appid = settings.PAYMENT_APP_ID;
    const invocationEnv = parsed?.namespace || invocation.TCB_ENV || invocation.SCF_NAMESPACE;
    if (!env || !appid || invocationEnv !== env) return reject('context_environment', '支付身份尚未配置');
    if (invocation.WX_APPID !== appid) return reject('context_app', '支付身份尚未配置');
    if (!openid) return reject('context_account_missing', '支付身份尚未配置');

    const iat = Math.floor(now() / 1000);
    // Existing no-action calls still issue the legacy token. RPC actions never return a proof.
    if (!event || !Object.hasOwn(event, 'action')) {
      const key = readKey(settings.PAYMENT_IDENTITY_HMAC_KEY);
      if (!key) return unavailable('支付身份尚未配置');
      const exp = iat + 300;
      const token = signedPayload({ issuer: 'omo-payment-identity-v1', openid, env, appid,
        iat, exp, nonce: randomBytes(16).toString('hex') }, key);
      return { code: 0, data: { token, expiresAt: exp * 1000 } };
    }

    if (env !== STAGING_ENV || appid !== APP_ID) return unavailable();
    if (typeof openid !== 'string' || !OPENID.test(openid)) return reject('context_account_format');
    if (typeof event !== 'object' || Array.isArray(event)) return reject('event_shape');
    if (event.action === 'acceptancePayment' && Object.hasOwn(event, 'command')) {
      return sendCheckout(event.command, { openid, now: iat * 1000 }, settings, request);
    }
    const op = event.action === 'prepareIdentity' ? 'prepare' : event.action === 'readIdentity' ? 'read' : null;
    if (!op) return unavailable();
    const refKey = op === 'prepare' ? 'sessionRef' : 'preparationRef';
    const otherRefKey = op === 'prepare' ? 'preparationRef' : 'sessionRef';
    const ref = event[refKey];
    const pattern = op === 'prepare' ? SESSION_REF : PREPARATION_REF;
    if (!Object.hasOwn(event, refKey) || typeof ref !== 'string' || !pattern.test(ref) ||
        Object.hasOwn(event, otherRefKey)) return reject('event_reference');
    // The live WeChat event can carry metadata beyond these two fields.
    // Never use or forward it; identity comes only from this invocation's trusted context.

    const encoded = settings.PAYMENT_IDENTITY_PREPARATION_HMAC_KEY;
    const key = readKey(encoded);
    const url = fixedRpcUrl(settings.PAYMENT_IDENTITY_PREPARATION_RPC_URL);
    if (!key || encoded === settings.PAYMENT_IDENTITY_HMAC_KEY) return reject('rpc_key', '支付身份尚未配置');
    if (!url) return reject('rpc_endpoint', '支付身份尚未配置');
    const proof = signedPayload({
      iss: 'omo-payment-preparation-v1', aud: 'payment-acceptance-staging', env, appid, openid, op, ref, iat, exp: iat + 30
    }, key);
    try {
      const response = await request(url, { method: 'POST', redirect: 'error',
        signal: AbortSignal.timeout(4000), headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ proof }) });
      return preparationResult(await response.json(), response.ok, op, ref);
    } catch { return retry(); }
  };
}

exports.main = createHandler();
exports.createHandler = createHandler;
