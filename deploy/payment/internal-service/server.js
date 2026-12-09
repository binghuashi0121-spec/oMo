'use strict';

const express = require('express');
const { createServer: createHttpServer } = require('node:http');
const { registerPaymentGateway } = require('../../../omo-mqtt-bridge/paymentGateway');
const { createPaymentService } = require('../../../omo-mqtt-bridge/paymentService');
const { createWechatPayProvider } = require('../../../omo-mqtt-bridge/wechatPayProvider');
const { createPaymentIdentityVerifier } = require('../../../omo-mqtt-bridge/paymentIdentity');
const { registerIdentityPreparationRoutes } = require('../../../omo-mqtt-bridge/paymentIdentityPreparation');
const { createIdentityPreparationRpc } = require('./identity-preparation-rpc');
const { createCheckoutRpc } = require('./checkout-rpc');
const { prepareRuntimeSecrets } = require('./runtime-secrets');
const { prepareDatabaseCredentials, restrictPaymentDatabase } = require('./runtime-database');

const name = 'payment-acceptance-staging';
const staging = 'omo-platform-staging-d5a30d0fd8f';

function createServer({ env = process.env, db, provider = createWechatPayProvider({ env }), now, runtimeSecretsReady = false,
  databaseStatus = { ready: false } } = {}) {
  const app = express();
  const identityVerifier = createPaymentIdentityVerifier(env, now);
  const identityRpc = createIdentityPreparationRpc({ env, now });
  const checkout = createCheckoutRpc({ env, now });
  if (env.PAYMENT_IDENTITY_PREPARATION_RPC_ENABLED === 'true' && (!identityRpc.ready || !db)) {
    throw new Error('Identity preparation RPC requires dedicated credentials and the staging database');
  }
  if (env.PAYMENT_ACCEPTANCE_CHECKOUT_RPC_ENABLED === 'true' && (!checkout.ready || !db)) {
    throw new Error('Checkout RPC requires an independent key, a confirmed identity reference and staging database');
  }
  const service = createPaymentService({
    db: db ? restrictPaymentDatabase(db) : undefined, provider, env, now, acceptanceOnly: true, identityReady: identityVerifier.enabled
  });
  if (service.processingEnabled && (env.TCB_ENV !== staging || !db || !identityVerifier.enabled || env.WECHAT_APP_ID !== provider.appId)) {
    throw new Error('Payment processing requires staging, a database and a payment identity verifier');
  }
  app.disable('x-powered-by');
  app.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  app.use(express.json({ limit: '64kb', verify: (req, res, bytes) => { req.rawBody = Buffer.from(bytes); } }));
  app.get('/health', (req, res) => res.json({ ok: true, service: name, processingEnabled: service.processingEnabled,
    runtimeSecretsReady, identityReady: identityVerifier.enabled, identityPreparationRpcReady: identityRpc.ready,
    checkoutRpcReady: checkout.ready, databaseReady: databaseStatus.ready }));
  const preparations = registerIdentityPreparationRoutes(app, { env, db: db ? restrictPaymentDatabase(db) : undefined,
    identityVerifier, identityRpcReady: identityRpc.ready, now });
  identityRpc.register(app, preparations);
  checkout.register(app, preparations, service);
  registerPaymentGateway(app, { service, provider, identityVerifier, acceptanceOnly: true,
    acceptanceRpcOnly: checkout.ready, acceptancePreflightEnabled: checkout.preflightEnabled });
  app.use((req, res) => res.status(404).json({ code: 'NOT_FOUND' }));
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err.status === 413 ? 413 : err.status === 400 ? 400 : 500;
    return res.status(status).json({ code: 'FAIL', message: 'Request could not be processed' });
  });

  const server = createHttpServer(app);
  if (service.processingEnabled) {
    const timer = setInterval(() => service.sweep().catch(() => console.warn('[PAYMENT] worker unavailable')), 15000);
    timer.unref();
    server.once('close', () => clearInterval(timer));
  }
  return server;
}

function startServer(env = process.env) {
  if (env.TCB_ENV && env.TCB_ENV !== staging) throw new Error('This service runs only in staging');
  const secrets = prepareRuntimeSecrets(env);
  let databaseSecrets;
  const cleanup = () => { databaseSecrets?.cleanup(); secrets.cleanup(); };
  try {
    databaseSecrets = prepareDatabaseCredentials(env);
    const provider = createWechatPayProvider({ env: secrets.env });
    const probeDatabase = env.PAYMENT_DATABASE_PREFLIGHT === 'true';
    const identitySetupRequested = env.PAYMENT_ACCEPTANCE_IDENTITY_SETUP_ENABLED === 'true';
    const identityReadConfigured = Boolean(env.PAYMENT_IDENTITY_HMAC_KEY) || env.PAYMENT_IDENTITY_PREPARATION_RPC_ENABLED === 'true' ||
      env.PAYMENT_ACCEPTANCE_CHECKOUT_RPC_ENABLED === 'true';
    const cloudbase = provider.enabled || probeDatabase || identitySetupRequested || identityReadConfigured
      ? require('@cloudbase/node-sdk') : undefined;
    const context = cloudbase?.getCloudbaseContext() || {};
    const databaseCredentialsReady = Boolean(databaseSecrets.options || env.CLOUDBASE_APIKEY ||
      (context.TENCENTCLOUD_SECRETID && context.TENCENTCLOUD_SECRETKEY));
    if ((provider.enabled || identitySetupRequested) && !databaseCredentialsReady) throw new Error('Database credentials are required');
    const db = cloudbase && databaseCredentialsReady ? restrictPaymentDatabase(cloudbase.init({ env: staging,
      ...(databaseSecrets.options || (env.CLOUDBASE_APIKEY ? { accessKey: env.CLOUDBASE_APIKEY } : {})) }).database()) : undefined;
    const databaseStatus = { ready: false };
    const server = createServer({ env: secrets.env, db, provider, runtimeSecretsReady: secrets.ready, databaseStatus })
      .listen(Number(env.PORT || 3000), '0.0.0.0');
    if (probeDatabase && db) {
      Promise.resolve().then(() => db.collection('payment_orders').where({ kind: 'payment_acceptance' }).limit(1).get())
        .then(result => {
          if (!Array.isArray(result?.data) || result.code || result.error) throw new Error();
          databaseStatus.ready = true;
        })
        .catch(() => console.warn('[PAYMENT] database preflight unavailable'));
    } else if (probeDatabase) {
      console.warn('[PAYMENT] database credentials unavailable');
    }
    process.once('exit', cleanup);
    server.once('close', () => { process.removeListener('exit', cleanup); cleanup(); });
    server.once('error', () => { process.removeListener('exit', cleanup); cleanup(); });
    return server;
  } catch {
    cleanup();
    throw new Error('PAYMENT_SERVICE_STARTUP_INVALID');
  }
}

if (require.main === module) {
  try {
    const server = startServer();
    for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => server.close(() => process.exit(0)));
  } catch {
    console.error('[PAYMENT] startup configuration unavailable');
    process.exitCode = 1;
  }
}

module.exports = { createServer, startServer };
