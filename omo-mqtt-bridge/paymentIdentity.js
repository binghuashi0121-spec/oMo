const { createHmac, timingSafeEqual } = require('node:crypto');
function createPaymentIdentityVerifier(env = process.env, now = Date.now) {
  const encodedKey = env.PAYMENT_IDENTITY_HMAC_KEY;
  if (!encodedKey) return { enabled: false, verify: () => null };
  const key = Buffer.from(encodedKey, 'base64');
  if (key.length !== 32 || key.toString('base64') !== encodedKey) throw new Error('Payment identity key must be canonical base64 of 32 random bytes');
  return { enabled: true, verify(token) {
    try {
      if (typeof token !== 'string' || token.length > 2048) return null;
      const [payload, signature, extra] = token.split('.');
      if (extra || !payload || !signature) return null;
      const expected = createHmac('sha256', key).update(payload).digest();
      const supplied = Buffer.from(signature, 'base64url');
      if (supplied.length !== expected.length || !timingSafeEqual(expected, supplied)) return null;
      const identity = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      const seconds = Math.floor(now() / 1000);
      if (identity.env !== env.TCB_ENV || identity.appid !== env.WECHAT_APP_ID || identity.issuer !== 'omo-payment-identity-v1' ||
          !/^[A-Za-z0-9_-]{6,128}$/.test(identity.openid || '') || !Number.isSafeInteger(identity.iat) || !Number.isSafeInteger(identity.exp) ||
          identity.iat > seconds + 30 || identity.exp <= seconds || identity.exp - identity.iat !== 300) return null;
      return { openid: identity.openid, appid: identity.appid, env: identity.env };
    } catch { return null; }
  } };
}
function signedIdentityMatches(req, verifier, openid) {
  const identity = verifier?.verify(req.headers?.['x-omo-payment-token']);
  return Boolean(identity && identity.openid === openid);
}
module.exports = { createPaymentIdentityVerifier, signedIdentityMatches };
