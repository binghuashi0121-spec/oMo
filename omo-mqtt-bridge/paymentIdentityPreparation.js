const { createHash } = require('node:crypto');
const { getTrustedCloudBaseIdentity } = require('./cloudbaseIdentity');
const { runTransaction } = require('./transactionDb');
const { reference } = require('./paymentAcceptance');

const STAGING_ENV = 'omo-platform-staging-d5a30d0fd8f';
const APP_ID = 'wx6443442c17eb3220';
const KIND = 'acceptance_identity_preparation';
const MAX_WINDOW_MS = 30 * 60 * 1000;
const FINANCIAL_SWITCHES = [
  'WECHAT_PAY_ENABLED', 'WECHAT_PAY_LIVE_APPROVED',
  'WECHAT_PAY_ACCEPT_NEW_ORDERS', 'PAYMENT_ACCEPTANCE_ENABLED'
];

function preparationId({ envId, sessionRef, openid }) {
  return 'I' + createHash('sha256').update(`${envId}:${sessionRef}:${openid}`).digest('hex').slice(0, 28);
}

function preparationView(record, now = Date.now()) {
  return {
    preparationRef: record.preparationRef,
    status: record.status === 'confirmed' ? 'confirmed' : Date.parse(record.expiresAt) <= now ? 'expired' : 'pending',
    expiresAt: record.expiresAt
  };
}

function preparationError(code, message, status = 409) {
  return Object.assign(new Error(message), { code: `PAYMENT_IDENTITY_PREPARATION_${code}`, status });
}

async function readRecord(db, id) {
  try {
    const result = await db.collection('payment_customer_locks').doc(id).get();
    if (result?.code || result?.error) throw new Error('PAYMENT_IDENTITY_PREPARATION_DATABASE_READ_FAILED');
    return Array.isArray(result?.data) ? result.data[0] || null : result?.data || null;
  } catch (error) {
    if (/document.*(?:not exist|not found)|DATABASE_DOCUMENT_NOT_EXIST/i.test(`${error.code} ${error.message}`)) return null;
    throw error;
  }
}

function createIdentityPreparationService({ env = process.env, db, identityReady = false, now = Date.now } = {}) {
  const sessionRef = env.PAYMENT_ACCEPTANCE_IDENTITY_SETUP_SESSION_REF;
  const expiresAt = env.PAYMENT_ACCEPTANCE_IDENTITY_SETUP_EXPIRES_AT;
  const expiry = Date.parse(expiresAt || '');
  const startedAt = now();
  const environmentReady = env.TCB_ENV === STAGING_ENV && env.WECHAT_APP_ID === APP_ID && Boolean(db) && identityReady;
  const configured = environmentReady && env.PAYMENT_ACCEPTANCE_IDENTITY_SETUP_ENABLED === 'true' && reference(sessionRef) &&
    Number.isFinite(expiry) && expiry > startedAt && expiry - startedAt <= MAX_WINDOW_MS;
  const fundsClosed = () => FINANCIAL_SWITCHES.every(name => env[name] === 'false');

  function config() {
    return configured && fundsClosed() && now() < expiry
      ? { enabled: true, sessionRef, expiresAt }
      : { enabled: false };
  }

  async function prepare(openid, input) {
    if (!config().enabled) throw preparationError('DISABLED', '身份准备窗口尚未开启或已经结束');
    if (!input || Array.isArray(input) || typeof input !== 'object' ||
        Object.keys(input).some(key => key !== 'sessionRef') || input.sessionRef !== sessionRef) {
      throw preparationError('INVALID_INPUT', '身份准备窗口不匹配，请刷新后重试');
    }
    const id = preparationId({ envId: env.TCB_ENV, sessionRef, openid });
    const record = await runTransaction(db, async transaction => {
      const existing = await readRecord(transaction, id);
      if (existing) {
        if (existing.kind !== KIND || existing.preparationRef !== id || existing.openid !== openid ||
            existing.envId !== env.TCB_ENV || existing.appId !== env.WECHAT_APP_ID ||
            existing.sessionRef !== sessionRef || existing.expiresAt !== expiresAt ||
            !['pending', 'confirmed'].includes(existing.status)) {
          throw preparationError('CONFLICT', '身份准备记录已变化，请联系验收负责人');
        }
        return existing;
      }
      const timestamp = new Date(now());
      const created = {
        kind: KIND, preparationRef: id, status: 'pending', envId: env.TCB_ENV,
        appId: env.WECHAT_APP_ID, openid, sessionRef, expiresAt,
        createdAt: timestamp, updatedAt: timestamp
      };
      await transaction.collection('payment_customer_locks').doc(id).set(created);
      return created;
    });
    return preparationView(record, now());
  }

  async function owned(openid, id) {
    if (!environmentReady || !/^I[a-f0-9]{28}$/.test(id || '')) {
      throw preparationError('NOT_FOUND', '身份准备记录不存在', 404);
    }
    const record = await readRecord(db, id);
    if (!record || record.kind !== KIND || record.preparationRef !== id || record.openid !== openid ||
        record.envId !== env.TCB_ENV || record.appId !== env.WECHAT_APP_ID ||
        !['pending', 'confirmed'].includes(record.status) || !Number.isFinite(Date.parse(record.expiresAt))) {
      throw preparationError('NOT_FOUND', '身份准备记录不存在', 404);
    }
    return preparationView(record, now());
  }

  return { config, prepare, owned };
}

function registerIdentityPreparationRoutes(app, { env, db, identityVerifier, now }) {
  const service = createIdentityPreparationService({ env, db, identityReady: identityVerifier.enabled, now });
  const prefix = '/mqtt/payment/acceptance';
  app.get(`${prefix}/config`, (req, res, next) => {
    const json = res.json;
    res.json = function(body) {
      if (body?.code === 0 && body.data && typeof body.data === 'object') {
        return json.call(this, { ...body, data: { ...body.data, identityPreparation: service.config() } });
      }
      return json.call(this, body);
    };
    next();
  });

  const authenticated = action => async (req, res) => {
    const identity = getTrustedCloudBaseIdentity(req);
    const signed = identityVerifier.verify(req.headers['x-omo-payment-token']);
    if (!identity || !signed || env.TCB_ENV !== STAGING_ENV || env.WECHAT_APP_ID !== APP_ID ||
        identity.env !== env.TCB_ENV || identity.appid !== env.WECHAT_APP_ID ||
        signed.openid !== identity.openid || signed.env !== identity.env || signed.appid !== identity.appid) {
      return res.status(401).json({ code: 'PAYMENT_IDENTITY_REQUIRED', msg: '支付身份未确认，请从小程序重新操作' });
    }
    try {
      return res.json({ code: 0, msg: 'ok', data: await action(req, identity.openid) });
    } catch (error) {
      if (typeof error.code === 'string' && error.code.startsWith('PAYMENT_IDENTITY_PREPARATION_')) {
        return res.status(error.status || 409).json({ code: error.code, msg: error.message });
      }
      return res.status(503).json({ code: 'PAYMENT_IDENTITY_PREPARATION_RETRY', msg: '身份准备状态暂未确认，请稍后重试' });
    }
  };
  app.post(`${prefix}/identity-preparations`, authenticated((req, openid) => service.prepare(openid, req.body)));
  app.get(`${prefix}/identity-preparations/:id`, authenticated((req, openid) => service.owned(openid, req.params.id)));
  return service;
}

module.exports = { createIdentityPreparationService, registerIdentityPreparationRoutes, preparationId, preparationView,
  STAGING_ENV, APP_ID, KIND, MAX_WINDOW_MS };
