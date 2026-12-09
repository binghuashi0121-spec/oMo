'use strict';

const { createHash, createHmac, timingSafeEqual } = require('node:crypto');
const STAGING_ENV = 'omo-platform-staging-d5a30d0fd8f';
const APP_ID = 'wx6443442c17eb3220';
const AUDIENCE = 'payment-acceptance-staging';
const PATH = '/mqtt/payment/acceptance/checkout-rpc';
const ISSUER = 'omo-payment-checkout-v1';
const ACCOUNT = /^[A-Za-z0-9_-]{8,128}$/;
const PREPARATION_REF = /^I[a-f0-9]{28}$/;
const PAYMENT_ID = /^P[a-f0-9]{28}$/;
const IDEMPOTENCY = /^[A-Za-z0-9_-]{8,80}$/;
const CLAIMS = ['iss', 'aud', 'env', 'appid', 'openid', 'operation', 'inputHash', 'iat', 'exp'];

function fields(value, names) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));
}

function inputFor(operation, input) {
  if (['preflight', 'config', 'active'].includes(operation)) return fields(input, []) ? {} : null;
  if (operation === 'create') {
    return fields(input, ['idempotencyKey']) && typeof input.idempotencyKey === 'string' &&
      IDEMPOTENCY.test(input.idempotencyKey) ? { idempotencyKey: input.idempotencyKey } : null;
  }
  if (['read', 'sync', 'retry', 'close'].includes(operation)) {
    return fields(input, ['paymentId']) && typeof input.paymentId === 'string' &&
      PAYMENT_ID.test(input.paymentId) ? { paymentId: input.paymentId } : null;
  }
  return null;
}

function readKey(encoded, legacy, preparation) {
  if (typeof encoded !== 'string' || encoded.length !== 44 || encoded === legacy || encoded === preparation) return null;
  const key = Buffer.from(encoded, 'base64');
  return key.length === 32 && key.toString('base64') === encoded ? key : null;
}

function digest(input) {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}

function sign({ openid, operation, input, now }, key) {
  const iat = Math.floor(now / 1000);
  const payload = Buffer.from(JSON.stringify({
    iss: ISSUER, aud: AUDIENCE, env: STAGING_ENV, appid: APP_ID, openid, operation,
    inputHash: digest(input), iat, exp: iat + 30
  })).toString('base64url');
  return payload + '.' + createHmac('sha256', key).update(payload).digest('base64url');
}

function verify(proof, input, key, now) {
  if (!key || typeof proof !== 'string' || !/^[A-Za-z0-9_-]{1,1024}\.[A-Za-z0-9_-]{43}$/.test(proof)) return null;
  const [payload, encodedMac] = proof.split('.');
  const raw = Buffer.from(payload, 'base64url'), mac = Buffer.from(encodedMac, 'base64url');
  if (raw.toString('base64url') !== payload || mac.length !== 32 || mac.toString('base64url') !== encodedMac ||
      !timingSafeEqual(mac, createHmac('sha256', key).update(payload).digest())) return null;
  let claim;
  try { claim = JSON.parse(raw.toString('utf8')); } catch { return null; }
  if (!fields(claim, CLAIMS) || Buffer.from(JSON.stringify(claim)).toString('base64url') !== payload) return null;
  const normalized = inputFor(claim.operation, input), current = Math.floor(now / 1000);
  if (!normalized || claim.inputHash !== digest(normalized) || claim.iss !== ISSUER || claim.aud !== AUDIENCE ||
      claim.env !== STAGING_ENV || claim.appid !== APP_ID || typeof claim.openid !== 'string' || !ACCOUNT.test(claim.openid) ||
      !Number.isSafeInteger(claim.iat) || !Number.isSafeInteger(claim.exp) || claim.iat > current + 5 ||
      claim.exp !== claim.iat + 30 || claim.exp <= current) return null;
  return { openid: claim.openid, operation: claim.operation, input: normalized };
}

module.exports = { STAGING_ENV, APP_ID, AUDIENCE, PATH, ACCOUNT, PREPARATION_REF, fields, inputFor, readKey, sign, verify };
