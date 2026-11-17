const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { prepareDatabaseCredentials, restrictPaymentDatabase } = require('../../deploy/payment/internal-service/runtime-database');
const { runTransaction } = require('../../omo-mqtt-bridge/transactionDb');

const credentials = { secretId: 'synthetic-cam-id', secretKey: 'synthetic-cam-secret', token: 'synthetic-session-token' };
const encoded = value => Buffer.from(JSON.stringify(value)).toString('base64');
const config = () => ({ PAYMENT_DATABASE_CREDENTIALS_B64: encoded(credentials) });

test('database credential materialization uses restricted files and maps the SDK session token', () => {
  const input = config();
  const prepared = prepareDatabaseCredentials(input);
  try {
    assert.deepEqual(prepared.options, { secretId: credentials.secretId, secretKey: credentials.secretKey, sessionToken: credentials.token });
    assert.equal(fs.statSync(path.dirname(prepared.filePath)).mode & 0o777, 0o700);
    assert.equal(fs.statSync(prepared.filePath).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(fs.readFileSync(prepared.filePath)), credentials);
    assert.ok(input.PAYMENT_DATABASE_CREDENTIALS_B64);
    const other = prepareDatabaseCredentials(config());
    try { assert.notEqual(other.filePath, prepared.filePath); } finally { other.cleanup(); }
  } finally { prepared.cleanup(); }
  assert.equal(fs.existsSync(prepared.filePath), false);
  prepared.cleanup();
});

test('database credentials reject ambiguous, partial and malformed configuration without disclosing values', () => {
  assert.equal(prepareDatabaseCredentials({}).options, undefined);
  for (const patch of [
    { PAYMENT_DATABASE_CREDENTIALS_PATH: '/existing/credentials.json' },
    { CLOUDBASE_APIKEY: 'synthetic-admin-key' },
    { PAYMENT_DATABASE_CREDENTIALS_B64: 'synthetic-invalid-base64' },
    { PAYMENT_DATABASE_CREDENTIALS_B64: encoded({ secretId: credentials.secretId }) },
    { PAYMENT_DATABASE_CREDENTIALS_B64: encoded({ ...credentials, secretKey: '' }) },
    { PAYMENT_DATABASE_CREDENTIALS_B64: encoded({ ...credentials, token: '' }) },
    { PAYMENT_DATABASE_CREDENTIALS_B64: encoded({ ...credentials, env: 'other-env' }) },
    { PAYMENT_DATABASE_CREDENTIALS_B64: encoded([credentials]) },
    { PAYMENT_DATABASE_CREDENTIALS_B64: encoded(null) }
  ]) assert.throws(() => prepareDatabaseCredentials({ ...config(), ...patch }),
    { message: 'PAYMENT_DATABASE_CREDENTIAL_CONFIGURATION_INVALID' });
});

test('existing credential files require owner-only permissions and cannot be symlinks', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'omo-payment-database-test-'));
  fs.chmodSync(directory, 0o700);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'credentials.json');
  fs.writeFileSync(file, JSON.stringify(credentials), { mode: 0o600 });
  const env = { PAYMENT_DATABASE_CREDENTIALS_PATH: file };
  const existing = prepareDatabaseCredentials(env);
  existing.cleanup();
  assert.equal(fs.existsSync(file), true);
  for (const mode of [0o644, 0o640, 0o400]) {
    fs.chmodSync(file, mode);
    assert.throws(() => prepareDatabaseCredentials(env), /CONFIGURATION_INVALID/);
  }
  fs.chmodSync(file, 0o600);
  fs.chmodSync(directory, 0o755);
  assert.throws(() => prepareDatabaseCredentials(env), /CONFIGURATION_INVALID/);
  fs.chmodSync(directory, 0o700);
  const link = path.join(directory, 'link.json');
  fs.symlinkSync(file, link);
  assert.throws(() => prepareDatabaseCredentials({ PAYMENT_DATABASE_CREDENTIALS_PATH: link }), /CONFIGURATION_INVALID/);
  assert.throws(() => prepareDatabaseCredentials({ PAYMENT_DATABASE_CREDENTIALS_PATH: 'relative.json' }), /CONFIGURATION_INVALID/);
});

test('payment database blocks vehicle, trip and other business collections before reaching the SDK', async () => {
  const calls = [];
  const collection = name => { calls.push(name); return { name }; };
  const db = restrictPaymentDatabase({ collection, command: {}, runTransaction: async callback => callback({ collection }) });
  assert.equal(restrictPaymentDatabase(db), db);
  assert.equal(db.collection('payment_orders').name, 'payment_orders');
  await db.runTransaction(async transaction => {
    assert.equal(transaction.collection('payment_refunds').name, 'payment_refunds');
    for (const name of ['vehicles', 'trips', 'trip_runtime', 'payment_command_claims', 'admin_users', '', undefined]) {
      assert.throws(() => transaction.collection(name), /COLLECTION_DENIED/);
    }
  });
  for (const name of ['vehicles', 'trips', 'trip_runtime', 'trip_meter_samples', 'payment_command_claims', '__proto__']) {
    assert.throws(() => db.collection(name), /COLLECTION_DENIED/);
  }
  assert.deepEqual(calls, ['payment_orders', 'payment_refunds']);
  assert.equal(db.startTransaction, undefined);
});

test('legacy transaction adapter keeps collection checks for both references and business callbacks', async () => {
  const calls = [];
  const db = restrictPaymentDatabase({
    collection(name) { return { doc(id) { return { _coll: name, id }; } }; },
    async runTransaction(callback) {
      return callback({
        async get(reference) { calls.push(['get', reference._coll]); return { data: () => ({ status: 'success' }) }; },
        async set(reference) { calls.push(['set', reference._coll]); },
        async update(reference) { calls.push(['update', reference._coll]); }
      });
    }
  });
  await runTransaction(db, async transaction => {
    const order = transaction.collection('payment_orders').doc('synthetic-order');
    assert.equal((await order.get()).data.status, 'success');
    await order.update({ status: 'success' });
    assert.throws(() => transaction.collection('vehicles'), /COLLECTION_DENIED/);
  });
  await db.runTransaction(async transaction => {
    for (const method of ['get', 'set', 'update']) {
      assert.throws(() => transaction[method]({ _coll: 'trips' }), /COLLECTION_DENIED/);
      assert.throws(() => transaction[method]({}), /COLLECTION_DENIED/);
    }
  });
  assert.deepEqual(calls, [['get', 'payment_orders'], ['update', 'payment_orders']]);
});
