'use strict';

const protocol = require('../../../omo-mini-program/cloudfunctions/paymentIdentity/checkout-protocol');
const funds = ['WECHAT_PAY_ENABLED', 'WECHAT_PAY_LIVE_APPROVED', 'WECHAT_PAY_ACCEPT_NEW_ORDERS', 'PAYMENT_ACCEPTANCE_ENABLED'];
const errors = {
  PAYMENT_DISABLED: '收款未开启',
  PAYMENT_ACCEPTANCE_DISABLED: '当前验收未开放新增付款',
  PAYMENT_ACCEPTANCE_FORBIDDEN: '当前账号未获支付验收授权',
  PAYMENT_ACCEPTANCE_LIMIT: '本次验收额度已用完',
  PAYMENT_ACCEPTANCE_RECEIPT_REQUIRED: '上一笔须退款成功并登记到账',
  PAYMENT_ACCEPTANCE_POLICY_CHANGED: '验收配置已变化，请联系负责人',
  PAYMENT_IDEMPOTENCY_CONFLICT: '验收记录已变化，请联系负责人',
  PAYMENT_PENDING_EXISTS: '请先处理上一笔付款',
  PAYMENT_NOT_FOUND: '支付单不存在',
  PAYMENT_INVALID_INPUT: '验收请求无效'
};

function createCheckoutRpc({ env, now = Date.now, log = code => console.info(code) }) {
  const key = protocol.readKey(env.PAYMENT_ACCEPTANCE_CHECKOUT_HMAC_KEY,
    env.PAYMENT_IDENTITY_HMAC_KEY, env.PAYMENT_IDENTITY_PREPARATION_HMAC_KEY);
  const preparationRef = env.PAYMENT_ACCEPTANCE_CHECKOUT_PREPARATION_REF;
  const ready = Boolean(env.PAYMENT_ACCEPTANCE_CHECKOUT_RPC_ENABLED === 'true' && env.TCB_ENV === protocol.STAGING_ENV &&
    env.WECHAT_APP_ID === protocol.APP_ID && key && typeof preparationRef === 'string' && protocol.PREPARATION_REF.test(preparationRef));
  const preflightEnabled = () => ready && env.PAYMENT_ACCEPTANCE_CHECKOUT_PREFLIGHT === 'true' &&
    funds.every(name => env[name] === 'false') && !env.PAYMENT_ACCEPTANCE_OPENIDS && !env.PAYMENT_ACCEPTANCE_AUTHORIZATION_REF &&
    env.PAYMENT_ACCEPTANCE_IDENTITY_SETUP_ENABLED !== 'true' && env.PAYMENT_ACCEPTANCE_IDENTITY_SETUP_DIAGNOSTICS !== 'true' &&
    env.PAYMENT_ACCEPTANCE_IDENTITY_SETUP_SOURCE_DETAIL !== 'true';
  const offline = res => res.status(503).json({ code: 'PAYMENT_DISABLED', msg: errors.PAYMENT_DISABLED });
  const unauthorized = res => res.status(401).json({ code: 'PAYMENT_IDENTITY_REQUIRED', msg: '付款身份未确认' });

  async function authorize(req, preparations) {
    if (req.originalUrl !== protocol.PATH || !req.is('application/json') || !protocol.fields(req.body, ['proof', 'input'])) return null;
    const claims = protocol.verify(req.body.proof, req.body.input, key, now());
    if (!claims) return null;
    try {
      // The server pins this reference. The client never selects an identity record or OpenID.
      const identity = await preparations.owned(claims.openid, preparationRef);
      return identity?.status === 'confirmed' ? claims : null;
    } catch (err) {
      if (err?.code === 'PAYMENT_IDENTITY_PREPARATION_NOT_FOUND') return null;
      throw err;
    }
  }

  function register(app, preparations, service) {
    if (!ready) return;
    app.post(protocol.PATH, async (req, res) => {
      // Only the read-only check works with the financial service turned off.
      if (!service.processingEnabled && !preflightEnabled()) return offline(res);
      try {
        const claims = await authorize(req, preparations);
        if (!claims) return unauthorized(res);
        const { operation, openid, input } = claims;
        if (operation === 'preflight') {
          if (!preflightEnabled()) return offline(res);
          try { log('omo_checkout_identity_preflight_passed'); } catch {}
          return res.json({ code: 0, data: { verified: true } });
        }
        if (!service.processingEnabled) return offline(res);
        let data;
        if (operation === 'config') {
          const permitted = String(env.PAYMENT_ACCEPTANCE_OPENIDS || '').split(',').map(user => user.trim()).includes(openid);
          data = { ...service.acceptanceConfig(openid), recoveryEnabled: permitted };
        } else if (operation === 'active') {
          data = await service.acceptanceActive(openid);
        } else if (operation === 'create') {
          data = await service.createAcceptance({ openid, idempotencyKey: input.idempotencyKey });
        } else {
          const payment = await service.acceptanceOwned(input.paymentId, openid);
          if (operation === 'read') data = await service.view(payment);
          else if (operation === 'sync') data = await service.sync(input.paymentId, openid);
          else if (operation === 'retry') data = await service.retry(input.paymentId, openid);
          else if (operation === 'close') data = await service.close(input.paymentId, openid);
        }
        return res.json({ code: 0, data });
      } catch (err) {
        const code = typeof err?.code === 'string' && Object.hasOwn(errors, err.code) ? err.code : 'PAYMENT_RETRY';
        return res.status(code === 'PAYMENT_RETRY' ? 503 : 409).json({
          code, msg: errors[code] || '验收请求暂未完成，请稍后查询'
        });
      }
    });
  }

  return { ready, register, preflightEnabled };
}

module.exports = { createCheckoutRpc };
