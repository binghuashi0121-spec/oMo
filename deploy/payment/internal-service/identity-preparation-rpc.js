'use strict';

const { createHmac, timingSafeEqual } = require('node:crypto');
const { STAGING_ENV, APP_ID } = require('../../../omo-mqtt-bridge/paymentIdentityPreparation');
const { reference } = require('../../../omo-mqtt-bridge/paymentAcceptance');

const PATH = '/mqtt/payment/acceptance/identity-rpc';
const ISSUER = 'omo-payment-preparation-v1';
const AUDIENCE = 'payment-acceptance-staging';
const CLAIMS = ['iss', 'aud', 'env', 'appid', 'openid', 'op', 'ref', 'iat', 'exp'];
const FUNDS = ['WECHAT_PAY_ENABLED', 'WECHAT_PAY_LIVE_APPROVED', 'WECHAT_PAY_ACCEPT_NEW_ORDERS', 'PAYMENT_ACCEPTANCE_ENABLED'];
const ID = /^I[a-f0-9]{28}$/;

function createIdentityPreparationRpc({ env, now = Date.now }) {
  const encoded = env.PAYMENT_IDENTITY_PREPARATION_HMAC_KEY || '';
  const key = typeof encoded === 'string' && encoded.length === 44 ? Buffer.from(encoded, 'base64') : null;
  const ready = env.PAYMENT_IDENTITY_PREPARATION_RPC_ENABLED === 'true' && env.TCB_ENV === STAGING_ENV && env.WECHAT_APP_ID === APP_ID &&
    key?.length === 32 && key.toString('base64') === encoded && encoded !== env.PAYMENT_IDENTITY_HMAC_KEY;

  function verify(proof) {
    if (!ready || typeof proof !== 'string' || !/^[A-Za-z0-9_-]{1,768}\.[A-Za-z0-9_-]{43}$/.test(proof)) return null;
    const [payload, encodedMac] = proof.split('.');
    const mac = Buffer.from(encodedMac, 'base64url');
    const raw = Buffer.from(payload, 'base64url');
    if (mac.length !== 32 || mac.toString('base64url') !== encodedMac || raw.toString('base64url') !== payload ||
        !timingSafeEqual(mac, createHmac('sha256', key).update(payload).digest())) return null;
    let claim;
    try { claim = JSON.parse(raw.toString('utf8')); } catch { return null; }
    if (!claim || typeof claim !== 'object' || Array.isArray(claim) || Object.keys(claim).length !== CLAIMS.length ||
        !CLAIMS.every(k => Object.hasOwn(claim, k)) || Buffer.from(JSON.stringify(claim)).toString('base64url') !== payload) return null;
    const current = Math.floor(now() / 1000);
    if (claim.iss !== ISSUER || claim.aud !== AUDIENCE || claim.env !== STAGING_ENV || claim.appid !== APP_ID ||
        typeof claim.openid !== 'string' || !/^[A-Za-z0-9_-]{6,128}$/.test(claim.openid) ||
        !Number.isSafeInteger(claim.iat) || !Number.isSafeInteger(claim.exp) || claim.iat > current + 5 ||
        claim.exp !== claim.iat + 30 || claim.exp <= current ||
        !(claim.op === 'prepare' ? reference(claim.ref) : claim.op === 'read' && typeof claim.ref === 'string' && ID.test(claim.ref))) return null;
    return claim;
  }

  function register(app, service) {
    app.post(PATH, async (req, res) => {
      if (!ready || !FUNDS.every(name => env[name] === 'false') || env.PAYMENT_ACCEPTANCE_IDENTITY_SETUP_DIAGNOSTICS === 'true' ||
          env.PAYMENT_ACCEPTANCE_IDENTITY_SETUP_SOURCE_DETAIL === 'true') {
        return res.status(503).json({ code: 'PAYMENT_IDENTITY_PREPARATION_DISABLED', msg: '身份核验暂未开启' });
      }
      const body = req.body;
      const claim = req.originalUrl === PATH && req.is('application/json') && body && typeof body === 'object' && !Array.isArray(body) &&
        Object.keys(body).length === 1 && Object.hasOwn(body, 'proof') ? verify(body.proof) : null;
      if (!claim) return res.status(401).json({ code: 'PAYMENT_IDENTITY_REQUIRED', msg: '支付身份未确认' });
      try {
        // Prepare is transactional and idempotent for this account and session.
        // A repeated read only returns the same owner's existing record.
        const data = claim.op === 'prepare'
          ? await service.prepare(claim.openid, { sessionRef: claim.ref })
          : await service.owned(claim.openid, claim.ref);
        return res.json({ code: 0, data });
      } catch (error) {
        if (['PAYMENT_IDENTITY_PREPARATION_DISABLED', 'PAYMENT_IDENTITY_PREPARATION_INVALID_INPUT',
          'PAYMENT_IDENTITY_PREPARATION_NOT_FOUND', 'PAYMENT_IDENTITY_PREPARATION_CONFLICT'].includes(error.code)) {
          return res.status(error.status).json({ code: error.code, msg: error.message });
        }
        return res.status(503).json({ code: 'PAYMENT_IDENTITY_PREPARATION_RETRY', msg: '身份准备状态暂未确认，请稍后重试' });
      }
    });
  }

  return { ready: Boolean(ready), register };
}

module.exports = { createIdentityPreparationRpc, PATH };
