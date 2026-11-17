'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');
const { confirmIdentity } = require('./confirm-acceptance-identity');
const { STAGING_ENV } = require('../../omo-mqtt-bridge/paymentAcceptance');
const { memoryDatabase } = require('../../omo-mqtt-bridge/test/payment-memory');

const NOW = Date.parse('2026-11-17T08:00:00Z');
const env = { TCB_ENV: STAGING_ENV };

function fixture(t, overrides = {}, sdkStyle = false) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'omo-identity-operator-'));
  fs.chmodSync(directory, 0o700);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const openid = 'synthetic_payer_openid';
  const sessionRef = 'identity/setup-20261117';
  const preparationRef = 'I' + createHash('sha256').update(`${STAGING_ENV}:${sessionRef}:${openid}`).digest('hex').slice(0, 28);
  const record = { kind: 'acceptance_identity_preparation', preparationRef, status: 'pending',
    envId: STAGING_ENV, appId: 'wx6443442c17eb3220', openid, sessionRef,
    createdAt: new Date(NOW), updatedAt: new Date(NOW), expiresAt: new Date(NOW + 30 * 60 * 1000).toISOString(), ...overrides };
  const loadSdk = createRequire(require.resolve('../../deploy/payment/internal-service/package.json'));
  const db = memoryDatabase({ payment_customer_locks: { [preparationRef]: record } }, sdkStyle, loadSdk);
  const input = { target: 'staging', preparationRef, output: path.join(directory, 'payer-candidate.json'),
    operatorRef: 'operator/approved-person', evidenceRef: 'payer/phone-reference-confirmed', confirmPayerIdentity: true };
  return { directory, openid, record, db, input, options: { env, db, now: () => NOW } };
}

test('identity confirmation defaults to a validated read-only preview without exposing OpenID', async t => {
  const f = fixture(t);
  const before = f.db.dump();
  const result = await confirmIdentity({ target: f.input.target, preparationRef: f.input.preparationRef }, f.options);
  assert.equal(result.status, 'DRY_RUN_NO_DATABASE_WRITE');
  assert.equal(result.candidateWritten, false);
  assert.deepEqual(f.db.dump(), before);
  assert.equal(fs.existsSync(f.input.output), false);
  assert.ok(!JSON.stringify(result).includes(f.openid));
});

test('explicit confirmation atomically records evidence and emits one owner-only whitelist candidate', async t => {
  const f = fixture(t);
  const result = await confirmIdentity({ ...f.input, apply: true }, f.options);
  const record = f.db.dump().payment_customer_locks[f.input.preparationRef];
  assert.equal(record.status, 'confirmed');
  assert.equal(record.operatorRef, f.input.operatorRef);
  assert.equal(record.evidenceRef, f.input.evidenceRef);
  assert.equal(record.confirmedAt.getTime(), NOW);
  const candidate = JSON.parse(fs.readFileSync(f.input.output, 'utf8'));
  assert.equal(candidate.PAYMENT_ACCEPTANCE_OPENIDS, f.openid);
  assert.equal(candidate.preparationRef, f.input.preparationRef);
  assert.equal((fs.statSync(f.input.output).mode & 0o777), 0o600);
  assert.equal(Object.keys(candidate).some(key => key.includes('ENABLED') || key.includes('TOKEN')), false);
  assert.equal(result.status, 'PAYER_IDENTITY_CONFIRMED');
  assert.ok(!JSON.stringify(result).includes(f.openid));
  assert.deepEqual(fs.readdirSync(f.directory), ['payer-candidate.json']);
});

test('retries preserve confirmation evidence and refuse evidence replacement', async t => {
  const f = fixture(t);
  const input = { ...f.input, apply: true };
  await confirmIdentity(input, f.options);
  const bytes = fs.readFileSync(input.output);
  const before = f.db.dump();
  await confirmIdentity(input, { ...f.options, now: () => NOW + 1000 });
  assert.deepEqual(fs.readFileSync(input.output), bytes);
  assert.deepEqual(f.db.dump(), before);
  await assert.rejects(confirmIdentity({ ...input, evidenceRef: 'payer/different-reference' }, f.options));
  assert.deepEqual(f.db.dump(), before);
});

test('wrong environment, unconfirmed action and expired or tampered identities cannot write a candidate', async t => {
  const f = fixture(t);
  const input = { ...f.input, apply: true };
  await assert.rejects(confirmIdentity({ ...input, target: 'production' }, f.options));
  await assert.rejects(confirmIdentity({ ...input, confirmPayerIdentity: false }, f.options));
  await assert.rejects(confirmIdentity(input, { ...f.options, now: () => NOW + 30 * 60 * 1000 }));
  assert.equal(fs.existsSync(input.output), false);
  assert.equal(f.db.dump().payment_customer_locks[input.preparationRef].status, 'pending');
  for (const override of [{ kind: 'payment_lock' }, { appId: 'wx_other' }, { openid: 'different_payer' }]) {
    const bad = fixture(t, override);
    await assert.rejects(confirmIdentity({ ...bad.input, apply: true }, bad.options));
    assert.equal(fs.existsSync(bad.input.output), false);
  }
});

test('candidate directory permissions, symlinks and unrelated existing output are preserved', async t => {
  const f = fixture(t);
  const input = { ...f.input, apply: true };
  fs.chmodSync(f.directory, 0o755);
  await assert.rejects(confirmIdentity(input, f.options));
  fs.chmodSync(f.directory, 0o700);
  const unrelated = path.join(f.directory, 'keep.txt');
  fs.writeFileSync(unrelated, 'existing user data', { mode: 0o600 });
  fs.symlinkSync(unrelated, input.output);
  await assert.rejects(confirmIdentity(input, f.options));
  fs.unlinkSync(input.output);
  fs.writeFileSync(input.output, 'unrelated output', { mode: 0o600 });
  await assert.rejects(confirmIdentity(input, f.options));
  assert.equal(fs.readFileSync(input.output, 'utf8'), 'unrelated output');
  assert.equal(fs.readFileSync(unrelated, 'utf8'), 'existing user data');
  assert.equal(f.db.dump().payment_customer_locks[input.preparationRef].status, 'pending');
});

test('a committed confirmation can recover candidate output after a local write failure', async t => {
  const f = fixture(t);
  const input = { ...f.input, apply: true };
  const link = t.mock.method(fs, 'linkSync', () => { throw Object.assign(new Error('synthetic write unavailable'), { code: 'EIO' }); });
  await assert.rejects(confirmIdentity(input, f.options));
  assert.equal(f.db.dump().payment_customer_locks[input.preparationRef].status, 'confirmed');
  assert.equal(fs.existsSync(input.output), false);
  assert.deepEqual(fs.readdirSync(f.directory), []);
  link.mock.restore();
  const result = await confirmIdentity(input, { ...f.options, now: () => NOW + 1000 });
  assert.equal(result.candidateWritten, true);
  assert.equal(JSON.parse(fs.readFileSync(input.output)).PAYMENT_ACCEPTANCE_OPENIDS, f.openid);
});

test('restricted database credentials map temporary tokens and SDK transactions keep the operator scoped', async t => {
  const f = fixture(t, {}, true);
  const credentialsFile = path.join(f.directory, 'credentials.json');
  fs.writeFileSync(credentialsFile, JSON.stringify({ secretId: 'synthetic-id', secretKey: 'synthetic-key', token: 'synthetic-session' }), { mode: 0o600 });
  let config;
  const options = { env: { ...env, PAYMENT_DATABASE_CREDENTIALS_PATH: credentialsFile }, now: () => NOW,
    cloudbase: { init(value) { config = value; return { database: () => f.db }; } } };
  const result = await confirmIdentity({ ...f.input, apply: true }, options);
  assert.equal(result.status, 'PAYER_IDENTITY_CONFIRMED');
  assert.equal(config.sessionToken, 'synthetic-session');
  assert.equal(config.token, undefined);
  assert.deepEqual(Object.keys(f.db.dump()), ['payment_customer_locks']);
  assert.equal(fs.existsSync(credentialsFile), true);
});

test('document reads support array-style CloudBase results', async t => {
  const f = fixture(t);
  const db = { ...f.db, collection(name) {
    const collection = f.db.collection(name);
    return { ...collection, doc(id) {
      const doc = collection.doc(id);
      return { ...doc, async get() { const result = await doc.get(); return { data: result.data ? [result.data] : [] }; } };
    } };
  } };
  assert.equal((await confirmIdentity(f.input, { ...f.options, db })).status, 'DRY_RUN_NO_DATABASE_WRITE');
});
