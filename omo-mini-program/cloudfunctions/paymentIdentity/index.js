const cloudbase = require('@cloudbase/node-sdk');
const { createHmac, randomBytes } = require('node:crypto');
exports.main = async (event, invocationContext) => {
  // Parse THIS invocation, never the reused process's WX_OPENID environment.
  // Event/client fields are ignored. No public HTTP trigger is provisioned.
  let parsed;
  try { parsed = cloudbase.parseContext(invocationContext); } catch { return { code: 'PAYMENT_IDENTITY_UNAVAILABLE', msg: '支付身份未确认' }; }
  const invocation = parsed.environment || parsed.environ || {};
  const context = { OPENID: invocation.WX_OPENID, APPID: invocation.WX_APPID, ENV: parsed.namespace || invocation.TCB_ENV || invocation.SCF_NAMESPACE };
  const env = process.env.PAYMENT_ENV_ID, appid = process.env.PAYMENT_APP_ID;
  const encodedKey = process.env.PAYMENT_IDENTITY_HMAC_KEY || '';
  const key = Buffer.from(encodedKey, 'base64');
  if (!env || !appid || context.APPID !== appid || context.ENV !== env || !context.OPENID || key.length !== 32 || key.toString('base64') !== encodedKey) return { code: 'PAYMENT_IDENTITY_UNAVAILABLE', msg: '支付身份尚未配置' };
  const iat = Math.floor(Date.now() / 1000), exp = iat + 300;
  const payload = Buffer.from(JSON.stringify({ issuer:'omo-payment-identity-v1', openid:context.OPENID, env, appid, iat, exp, nonce:randomBytes(16).toString('hex') })).toString('base64url');
  return { code:0, data:{ token:`${payload}.${createHmac('sha256', key).update(payload).digest('base64url')}`, expiresAt:exp * 1000 } };
};
