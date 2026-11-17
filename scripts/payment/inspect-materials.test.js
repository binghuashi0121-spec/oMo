const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { inspectMaterials } = require('./inspect-materials');

test('offline material audit verifies matching certificate, merchant, serial and secure files without returning secrets', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omo-material-audit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = name => path.join(dir, name);
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', file('key'),
    '-out', file('cert'), '-days', '1', '-subj', '/CN=123456'], { stdio: 'ignore' });
  fs.chmodSync(file('key'), 0o600);
  fs.writeFileSync(file('api-key'), 'x'.repeat(32), { mode: 0o600 });
  const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  fs.writeFileSync(file('public'), pair.publicKey.export({ type: 'spki', format: 'pem' }));
  const cert = new crypto.X509Certificate(fs.readFileSync(file('cert')));
  const env = { WECHAT_APP_ID: 'wx6443442c17eb3220', WECHAT_PAY_MCH_ID: '123456',
    WECHAT_PAY_CERTIFICATE_PATH: file('cert'), WECHAT_PAY_MERCHANT_SERIAL: cert.serialNumber,
    WECHAT_PAY_PRIVATE_KEY_PATH: file('key'), WECHAT_PAY_API_V3_KEY_PATH: file('api-key'),
    WECHAT_PAY_PUBLIC_KEY_PATH: file('public'), WECHAT_PAY_PUBLIC_KEY_ID: 'PUB_KEY_ID_123456' };
  const report = inspectMaterials(env);
  assert.equal(report.status, 'OFFLINE_MATERIAL_CHECKS_PASS');
  assert.equal(report.networkAccessed, false);
  assert.equal(report.moneyMoved, false);
  assert.ok(!JSON.stringify(report).includes(dir));
  assert.ok(!JSON.stringify(report).includes('x'.repeat(32)));
  assert.equal(inspectMaterials({ ...env, WECHAT_PAY_MCH_ID: '654321' }).checks.certificateMerchant, false);
  assert.equal(inspectMaterials({ ...env, WECHAT_PAY_MERCHANT_SERIAL: 'ABCD' }).checks.certificateSerial, false);
  assert.equal(inspectMaterials(env, Date.parse(cert.validTo) + 1).checks.certificateValidity, false);
  fs.chmodSync(file('key'), 0o644);
  assert.equal(inspectMaterials(env).checks.merchantPrivateKey, false);
  fs.chmodSync(file('key'), 0o600);
  fs.writeFileSync(file('key'), pair.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  assert.equal(inspectMaterials(env).checks.certificatePrivateKeyMatch, false);
  assert.equal(inspectMaterials(env).checks.wechatPayPublicKey, false);
  fs.writeFileSync(file('api-key'), 'short');
  assert.equal(inspectMaterials(env).checks.apiV3Key, false);
});

test('missing materials fail closed without disclosing filenames or exception messages', () => {
  const report = inspectMaterials({ WECHAT_PAY_PRIVATE_KEY_PATH: '/missing/private/material.pem' });
  assert.equal(report.status, 'MATERIALS_NOT_READY');
  assert.ok(!JSON.stringify(report).includes('/missing'));
  assert.ok(report.externalChecksRequired.includes('public_key_id_matches_official_download'));
});
