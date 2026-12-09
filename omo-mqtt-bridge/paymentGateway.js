const { signedIdentityMatches } = require('./paymentIdentity');
const { getTrustedCloudBaseIdentity } = require('./cloudbaseIdentity');

async function notificationDeadline(operation) {
  let timer;
  try {
    return await Promise.race([operation, new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('Notification persistence deadline')), 4500); })]);
  } finally { clearTimeout(timer); }
}

function registerPaymentGateway(app, { service, provider, identityVerifier, acceptanceOnly = false,
  acceptanceRpcOnly = false, acceptancePreflightEnabled = () => false }) {
  const respond = (res, req, data) => res.status(200).json({ code: 0, msg: 'ok', data, requestId: req.requestId });
  const handler = action => async (req, res) => {
    if (acceptanceOnly && !service.processingEnabled) {
      if (req.path.endsWith('/acceptance/config')) return respond(res, req, {
        ...service.acceptanceConfig(), ...(acceptanceRpcOnly ? { checkoutPreflight: acceptancePreflightEnabled() } : {})
      });
      return res.status(503).json({ code: 'PAYMENT_DISABLED', msg: '收款未开启' });
    }
    if (acceptanceOnly && acceptanceRpcOnly) {
      return res.status(401).json({ code: 'PAYMENT_IDENTITY_REQUIRED', msg: '请从新版验收页确认付款身份' });
    }
    const identity = getTrustedCloudBaseIdentity(req);
    if (!identity || (provider.enabled && identity.appid !== provider.appId)) return res.status(401).json({ code: 'PAYMENT_IDENTITY_REQUIRED', msg: '请从已关联的小程序登录后操作' });
    if (req.path.endsWith('/payment/config')) return respond(res, req, service.config());
    if (!signedIdentityMatches(req, identityVerifier, identity.openid)) return res.status(401).json({ code: 'PAYMENT_IDENTITY_REQUIRED', msg: '支付身份未确认，请重新登录' });
    try { return respond(res, req, await action(req, identity.openid)); }
    catch (err) {
      const safe = typeof err.code === 'string' && /^(PAYMENT_|REFUND_)/.test(err.code);
      console.warn('[PAYMENT] request failed', { code: safe ? err.code : 'PAYMENT_RETRY', requestId: req.requestId });
      return res.status(safe ? 409 : 503).json({ code: safe ? err.code : 'PAYMENT_RETRY', msg: safe ? err.message : '支付状态暂未确认，请稍后重试，不要重复付款', requestId: req.requestId });
    }
  };
  const depositOwned = async (id, openid) => {
    const p = await service.owned(id, openid);
    if (p.kind === 'payment_acceptance') throw Object.assign(new Error('支付单不存在'), { code: 'PAYMENT_NOT_FOUND' });
    return p;
  };
  const assertAcceptanceClient = (req, amountFen) => {
    if (amountFen === 100 && req.headers['x-omo-acceptance-version'] !== '2') {
      throw Object.assign(new Error('请使用支持小额验收的新体验版'), { code: 'PAYMENT_ACCEPTANCE_CLIENT_VERSION' });
    }
  };
  for (const prefix of acceptanceOnly ? [] : ['', '/mqtt']) {
    app.get(`${prefix}/payment/config`, handler(() => service.config()));
    app.get(`${prefix}/payment/active`, handler(async (req, openid) => { const p = await service.active(openid); return p?.kind === 'payment_acceptance' ? null : p; }));
    app.post(`${prefix}/payment/orders`, handler((req, openid) => {
      if (Object.keys(req.body || {}).some(key => !['ugvID', 'idempotencyKey'].includes(key))) throw Object.assign(new Error('仅允许提交车辆和幂等标识'), { code: 'PAYMENT_INVALID_INPUT' });
      return service.create({ openid, ugvID: req.body.ugvID, idempotencyKey: req.body.idempotencyKey });
    }));
    app.get(`${prefix}/payment/orders/:id`, handler(async (req, openid) => { const p = await depositOwned(req.params.id, openid); return req.query.sync === '1' ? service.sync(p._id, openid) : service.view(p); }));
    app.post(`${prefix}/payment/orders/:id/retry`, handler(async (req, openid) => { await depositOwned(req.params.id, openid); return service.retry(req.params.id, openid); }));
    app.post(`${prefix}/payment/orders/:id/close`, handler(async (req, openid) => { await depositOwned(req.params.id, openid); return service.close(req.params.id, openid); }));
    app.post(`${prefix}/payment/orders/:id/fulfillment-failed`, handler(async (req, openid) => {
      const p = await depositOwned(req.params.id, openid);
      return service.cancelTrip(p.tripId, openid);
    }));
    app.post(`${prefix}/payment/supplements`, handler(() => service.supplement()));
  }
  for (const prefix of acceptanceOnly ? ['/mqtt'] : ['', '/mqtt']) {
    app.get(`${prefix}/payment/acceptance/config`, handler((req, openid) => {
      const config = service.acceptanceConfig(openid);
      return config.amountFen === 100 && req.headers['x-omo-acceptance-version'] !== '2' ? { ...config, enabled: false } : config;
    }));
    app.get(`${prefix}/payment/acceptance/active`, handler((req, openid) => service.acceptanceActive(openid)));
    app.post(`${prefix}/payment/acceptance/orders`, handler((req, openid) => {
      if (Object.keys(req.body || {}).some(key => key !== 'idempotencyKey')) throw Object.assign(new Error('仅允许提交幂等标识'), { code: 'PAYMENT_INVALID_INPUT' });
      assertAcceptanceClient(req, service.acceptanceConfig(openid).amountFen);
      return service.createAcceptance({ openid, idempotencyKey: req.body?.idempotencyKey });
    }));
    app.get(`${prefix}/payment/acceptance/orders/:id`, handler(async (req, openid) => {
      const p = await service.acceptanceOwned(req.params.id, openid);
      return req.query.sync === '1' ? service.sync(p._id, openid) : service.view(p);
    }));
    for (const action of ['retry', 'close']) app.post(`${prefix}/payment/acceptance/orders/:id/${action}`, handler(async (req, openid) => {
      const payment = await service.acceptanceOwned(req.params.id, openid);
      if (action === 'retry') assertAcceptanceClient(req, payment.amountFen);
      return service[action](req.params.id, openid);
    }));
    for (const kind of ['payment', 'refund']) {
      app.post(`${prefix}/payment/notify/${kind}`, async (req, res) => {
        if (!service.processingEnabled) return res.status(503).json({ code: 'FAIL', message: 'Payment unavailable' });
        try {
          const event = provider.verifyNotification({ headers: req.headers, rawBody: req.rawBody });
          if (kind === 'payment' && event.eventType === 'TRANSACTION.SUCCESS') await notificationDeadline(service.applyPayment(event.resource));
          else if (kind === 'refund' && ['REFUND.SUCCESS', 'REFUND.ABNORMAL', 'REFUND.CLOSED'].includes(event.eventType) && event.eventType === `REFUND.${event.resource.refund_status}` && event.resource.mchid === provider.mchId) await notificationDeadline(service.applyRefund(event.resource));
          else throw new Error('Unexpected payment event');
          // Durable transaction/outbox committed before acknowledgement. No outbound refund API inside the callback.
          return res.status(204).end();
        } catch { return res.status(400).json({ code: 'FAIL', message: 'Notification verification or persistence failed' }); }
      });
    }
  }
}
module.exports = { registerPaymentGateway };
