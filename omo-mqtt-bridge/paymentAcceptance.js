const { createHash } = require('node:crypto');
const STAGING_ENV = 'omo-platform-staging-d5a30d0fd8f';
const KIND = 'payment_acceptance';
const reference = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_./:-]{7,159}$/.test(value);
function acceptanceLimits(env) {
  const configured = String(env.PAYMENT_ACCEPTANCE_AMOUNT_FEN ?? '20000');
  if (!['100', '20000'].includes(configured)) {
    throw Object.assign(new Error('验收金额配置无效'), { code: 'PAYMENT_ACCEPTANCE_DISABLED' });
  }
  const amountFen = Number(configured);
  return { amountFen, maximumOrders: 2, maximumTotalFen: amountFen * 2 };
}
function acceptancePolicy(env, now = Date.now()) {
  const limits = acceptanceLimits(env);
  const users = String(env.PAYMENT_ACCEPTANCE_OPENIDS || '').split(',').map(s => s.trim()).filter(Boolean).sort();
  const expiresAt = Date.parse(env.PAYMENT_ACCEPTANCE_EXPIRES_AT || '');
  const valid = env.TCB_ENV === STAGING_ENV && env.PAYMENT_ACCEPTANCE_ENABLED === 'true' &&
    env.WECHAT_PAY_ACCEPT_NEW_ORDERS !== 'true' && reference(env.PAYMENT_ACCEPTANCE_AUTHORIZATION_REF) &&
    users.length === 1 && /^[A-Za-z0-9_-]{8,128}$/.test(users[0]) && Number.isFinite(expiresAt) && expiresAt > now;
  if (!valid) throw Object.assign(new Error('支付验收未启用或授权条件不完整'), { code: 'PAYMENT_ACCEPTANCE_DISABLED' });
  const authorizationRef = env.PAYMENT_ACCEPTANCE_AUTHORIZATION_REF;
  const id = 'A' + createHash('sha256').update(`${env.TCB_ENV}:${authorizationRef}`).digest('hex').slice(0, 28);
  // Preserve the original 200-yuan fingerprint for campaigns created before small-value acceptance.
  const fingerprint = createHash('sha256').update(JSON.stringify({ users, expiresAt, authorizationRef, amountFen: limits.amountFen, maximumOrders: limits.maximumOrders })).digest('hex');
  return { id, fingerprint, users, expiresAt, authorizationRef, ...limits };
}
module.exports = { acceptanceLimits, acceptancePolicy, KIND, STAGING_ENV, reference };
