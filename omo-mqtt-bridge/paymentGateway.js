const { signedIdentityMatches } = require('./paymentIdentity');
const { getTrustedCloudBaseIdentity } = require('./cloudbaseIdentity');

async function notificationDeadline(operation) {
  let timer;
  try {
    return await Promise.race([operation, new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('Notification persistence deadline')), 4500); })]);
  } finally { clearTimeout(timer); }
}

function registerPaymentGateway(app, { service, provider, identityVerifier }) {
  const respond = (res, req, data) => res.status(200).json({ code: 0, msg: 'ok', data, requestId: req.requestId });
  const handler = action => async (req, res) => {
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
  for (const prefix of ['', '/mqtt']) {
    app.get(`${prefix}/payment/config`, handler(() => service.config()));
    app.get(`${prefix}/payment/active`, handler((req, openid) => service.active(openid)));
    app.post(`${prefix}/payment/orders`, handler((req, openid) => {
      if (Object.keys(req.body || {}).some(key => !['ugvID', 'idempotencyKey'].includes(key))) throw Object.assign(new Error('仅允许提交车辆和幂等标识'), { code: 'PAYMENT_INVALID_INPUT' });
      return service.create({ openid, ugvID: req.body.ugvID, idempotencyKey: req.body.idempotencyKey });
    }));
    app.get(`${prefix}/payment/orders/:id`, handler(async (req, openid) => req.query.sync === '1' ? service.sync(req.params.id, openid) : service.view(await service.owned(req.params.id, openid))));
    app.post(`${prefix}/payment/orders/:id/retry`, handler((req, openid) => service.retry(req.params.id, openid)));
    app.post(`${prefix}/payment/orders/:id/close`, handler((req, openid) => service.close(req.params.id, openid)));
    app.post(`${prefix}/payment/orders/:id/fulfillment-failed`, handler(async (req, openid) => {
      const p = await service.owned(req.params.id, openid);
      return service.cancelTrip(p.tripId, openid);
    }));
    app.post(`${prefix}/payment/supplements`, handler(() => service.supplement()));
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
