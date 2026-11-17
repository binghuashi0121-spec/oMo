const assert = require('node:assert/strict');
const { generateKeyPairSync, randomBytes } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { prepareRuntimeSecrets } = require('../../deploy/payment/internal-service/runtime-secrets');
const { startServer } = require('../../deploy/payment/internal-service/server');

const pair = generateKeyPairSync('rsa', { modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const config = () => ({ TCB_ENV: 'omo-platform-staging-d5a30d0fd8f', WECHAT_PAY_ENABLED: 'false',
  WECHAT_PAY_LIVE_APPROVED: 'false', PAYMENT_ACCEPTANCE_ENABLED: 'false', PORT: '0',
  WECHAT_PAY_PRIVATE_KEY_B64: Buffer.from(pair.privateKey).toString('base64'),
  WECHAT_PAY_API_V3_KEY_B64: randomBytes(32).toString('base64'),
  WECHAT_PAY_PUBLIC_KEY_B64: Buffer.from(pair.publicKey).toString('base64') });

test('runtime materialization is owner-only, preserves inputs and cleans up', () => {
  const input = config();
  const prepared = prepareRuntimeSecrets(input);
  try {
    assert.equal(prepared.ready, true);
    assert.ok(input.WECHAT_PAY_PRIVATE_KEY_B64);
    assert.equal(prepared.env.WECHAT_PAY_PRIVATE_KEY_B64, undefined);
    const directory = path.dirname(prepared.env.WECHAT_PAY_PRIVATE_KEY_PATH);
    assert.equal(fs.statSync(directory).mode & 0o777, 0o700);
    for (const name of ['WECHAT_PAY_PRIVATE_KEY_PATH', 'WECHAT_PAY_API_V3_KEY_PATH', 'WECHAT_PAY_PUBLIC_KEY_PATH']) {
      assert.equal(fs.statSync(prepared.env[name]).mode & 0o777, 0o600);
      assert.equal(fs.lstatSync(prepared.env[name]).isSymbolicLink(), false);
    }
    assert.equal(fs.readFileSync(prepared.env.WECHAT_PAY_PRIVATE_KEY_PATH, 'utf8'), pair.privateKey);
    assert.equal(fs.readFileSync(prepared.env.WECHAT_PAY_API_V3_KEY_PATH).length, 32);
  } finally { prepared.cleanup(); }
  assert.equal(fs.existsSync(prepared.env.WECHAT_PAY_PRIVATE_KEY_PATH), false);
  prepared.cleanup();
});

test('existing file paths remain supported and invalid/mixed input reveals no secrets', () => {
  const paths = { WECHAT_PAY_PRIVATE_KEY_PATH: '/existing/private.pem', WECHAT_PAY_API_V3_KEY_PATH: '/existing/api-key' };
  const existing = prepareRuntimeSecrets(paths);
  assert.equal(existing.ready, false);
  assert.deepEqual(existing.env, paths);
  for (const patch of [
    { WECHAT_PAY_PRIVATE_KEY_PATH: '/conflict/private.pem' },
    { WECHAT_PAY_PUBLIC_KEY_B64: '' },
    { WECHAT_PAY_PRIVATE_KEY_B64: 'invalid-private-secret' },
    { WECHAT_PAY_API_V3_KEY_B64: Buffer.from('wrong-secret').toString('base64') },
    { WECHAT_PAY_PUBLIC_KEY_B64: Buffer.from(pair.privateKey).toString('base64') }
  ]) {
    assert.throws(() => prepareRuntimeSecrets({ ...config(), ...patch }),
      { message: 'PAYMENT_RUNTIME_SECRET_CONFIGURATION_INVALID' });
  }
});

test('cold starts create separate secret files and keep financial processing closed', async () => {
  for (let attempt = 0; attempt < 2; attempt++) {
    const server = startServer(config());
    try {
      await once(server, 'listening');
      const base = 'http://127.0.0.1:' + server.address().port;
      const health = await (await fetch(base + '/health')).json();
      assert.equal(health.runtimeSecretsReady, true);
      assert.equal(health.processingEnabled, false);
      const response = await fetch(base + '/mqtt/payment/notify/payment', { method: 'POST', body: '{}' });
      assert.equal(response.status, 503);
      assert.doesNotMatch(JSON.stringify(health), /PRIVATE KEY|B64|KEY_PATH|secrets-/);
    } finally { await new Promise(resolve => server.close(resolve)); }
  }
  assert.throws(() => startServer({ ...config(), TCB_ENV: 'production' }), /only in staging/);
});

test('closed database preflight stays available when runtime credentials are missing', async t => {
  const sdk = require('../../deploy/payment/internal-service/node_modules/@cloudbase/node-sdk');
  t.mock.method(sdk, 'getCloudbaseContext', () => ({}));
  t.mock.method(sdk, 'init', () => { throw new Error('Database must not be queried without credentials'); });
  const server = startServer({ ...config(), PAYMENT_DATABASE_PREFLIGHT: 'true' });
  try {
    await once(server, 'listening');
    const health = await (await fetch('http://127.0.0.1:' + server.address().port + '/health')).json();
    assert.equal(health.runtimeSecretsReady, true);
    assert.equal(health.processingEnabled, false);
    assert.equal(health.databaseReady, false);
    await new Promise(resolve => setImmediate(resolve));
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('closed preflight explicitly selects restricted CAM credentials and rejects SDK error results', async t => {
  const sdk = require('../../deploy/payment/internal-service/node_modules/@cloudbase/node-sdk');
  const expected = { secretId: 'synthetic-runtime-id', secretKey: 'synthetic-runtime-key', token: 'synthetic-runtime-token' };
  let result = { code: 'PERMISSION_DENIED', message: 'synthetic-sensitive-error' };
  t.mock.method(sdk, 'getCloudbaseContext', () => ({
    TENCENTCLOUD_SECRETID: 'ambient-administrator', TENCENTCLOUD_SECRETKEY: 'ambient-secret'
  }));
  t.mock.method(sdk, 'init', options => {
    assert.deepEqual(options, { env: 'omo-platform-staging-d5a30d0fd8f', secretId: expected.secretId,
      secretKey: expected.secretKey, sessionToken: expected.token });
    return { database: () => ({ collection(name) {
      assert.equal(name, 'payment_orders');
      return { where(filter) {
        assert.deepEqual(filter, { kind: 'payment_acceptance' });
        return { limit: () => ({ get() {
          if (typeof result === 'function') return result();
          return Promise.resolve(result);
        } }) };
      } };
    } }) };
  });
  const warnings = [];
  t.mock.method(console, 'warn', value => warnings.push(value));
  for (const sample of [result, { data: {} }, { data: [], error: 'failed' },
    () => { throw new Error('synthetic-sensitive-error'); }, { data: [] }]) {
    result = sample;
    const server = startServer({ ...config(), PAYMENT_DATABASE_PREFLIGHT: 'true',
      PAYMENT_DATABASE_CREDENTIALS_B64: Buffer.from(JSON.stringify(expected)).toString('base64') });
    try {
      await once(server, 'listening');
      await new Promise(resolve => setImmediate(resolve));
      const base = 'http://127.0.0.1:' + server.address().port;
      const health = await (await fetch(base + '/health')).json();
      assert.equal(health.databaseReady, Array.isArray(sample.data) && !sample.error);
      assert.equal(health.processingEnabled, false);
      assert.doesNotMatch(JSON.stringify(health), /synthetic-|secretId|filePath/);
    } finally { await new Promise(resolve => server.close(resolve)); }
  }
  assert.deepEqual(warnings, Array(4).fill('[PAYMENT] database preflight unavailable'));
});
