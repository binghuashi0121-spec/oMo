const { createHash } = require('node:crypto');
const { diagnoseCloudBaseIdentity, getTrustedCloudBaseIdentity } = require('./cloudbaseIdentity');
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

// Only report fixed reason codes. Request headers, tokens and identifiers must
// never be copied into the response or application logs.
function sourceRejectionCode(headers, signed) {
  if (!signed || headers['x-wx-openid'] !== signed.openid ||
      headers['x-wx-appid'] !== signed.appid || headers['x-wx-env'] !== signed.env) return 'S1';
  const source = headers['x-wx-source'];
  if (Array.isArray(source) || (typeof source === 'string' && source.includes(','))) return 'S4';
  if (source === 'wx_wx_client') return 'S2';
  return typeof source === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(source) ? 'S3' : 'S5';
}

// This opt-in probe can describe just the source marker to the matching caller.
// It never authenticates a request or allows the identity record to be written.
function sourceDetail(req, signed, config) {
  const headers = req.headers;
  if (!config.enabled || !req.body || Array.isArray(req.body) ||
      Object.keys(req.body).length !== 1 || req.body.sessionRef !== config.sessionRef ||
      !signed || headers['x-wx-openid'] !== signed.openid ||
      headers['x-wx-appid'] !== signed.appid || headers['x-wx-env'] !== signed.env) return '';
  const source = headers['x-wx-source'];
  return typeof source === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(source) &&
    ![signed.openid, signed.appid, signed.env].some(value => source.includes(value)) ? source : '';
}

function rejectionCode(req, identity, signed, token) {
  const codes = [];
  if (!signed) codes.push(token === undefined ? 'T0' : 'T1');
  if (!identity) {
    const d = diagnoseCloudBaseIdentity(req);
    if (!d.openidPresent) codes.push('O0');
    else if (!d.openidFormatValid) codes.push('O1');
    if (!d.envPresent) codes.push('E0');
    else if (!d.envMatchesExpected) codes.push('E1');
    if (!d.appidPresent) codes.push('A0');
    else if (!d.appidMatchesExpected) codes.push('A1');
    if (!d.sourcePresent) codes.push('S0');
    else if (!d.sourceAccepted) codes.push(sourceRejectionCode(req.headers, signed));
  } else if (signed && (signed.openid !== identity.openid || signed.env !== identity.env || signed.appid !== identity.appid)) {
    codes.push('M1');
  }
  return `ID-${codes.join('-') || 'C1'}`;
}

function registerIdentityPreparationRoutes(app, { env, db, identityVerifier, identityRpcReady = false, now }) {
  const service = createIdentityPreparationService({ env, db, identityReady: identityVerifier.enabled || identityRpcReady, now });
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
    const token = req.headers['x-omo-payment-token'];
    const signed = identityVerifier.verify(token);
    const sourceProbe = req.method === 'POST' && env.PAYMENT_ACCEPTANCE_IDENTITY_SETUP_SOURCE_DETAIL === 'true';
    if (sourceProbe || !identity || !signed || env.TCB_ENV !== STAGING_ENV || env.WECHAT_APP_ID !== APP_ID ||
        identity.env !== env.TCB_ENV || identity.appid !== env.WECHAT_APP_ID ||
        signed.openid !== identity.openid || signed.env !== identity.env || signed.appid !== identity.appid) {
      const config = service.config();
      let diagnostic = '';
      if (req.method === 'POST' && env.PAYMENT_ACCEPTANCE_IDENTITY_SETUP_DIAGNOSTICS === 'true' && config.enabled) {
        const source = sourceProbe ? sourceDetail(req, signed, config) : '';
        const code = rejectionCode(req, identity, signed, token);
        diagnostic = `（定位码 ${code}${source ? `；来源标记 ${source}` : ''}）`;
      }
      return res.status(401).json({ code: 'PAYMENT_IDENTITY_REQUIRED', msg: `支付身份未确认，请从小程序重新操作${diagnostic}` });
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
