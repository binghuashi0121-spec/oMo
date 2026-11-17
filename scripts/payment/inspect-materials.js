// Offline only: never starts a provider, calls WeChat, or changes credentials.
const fs = require('node:fs');
const crypto = require('node:crypto');

function inspectMaterials(env = process.env, now = Date.now()) {
  const checks = {};
  function check(name, action) {
    try { checks[name] = Boolean(action()); } catch { checks[name] = false; }
  }
  function read(name, secret = false) {
    const filename = env[name];
    if (typeof filename !== 'string' || !filename.startsWith('/')) throw new Error('Absolute path required');
    const stat = fs.lstatSync(filename);
    if (!stat.isFile() || stat.isSymbolicLink() || (secret && (stat.mode & 0o777) !== 0o600)) throw new Error('Unsafe material file');
    return fs.readFileSync(filename, 'utf8').trim();
  }
  let cert, key;
  check('appId', () => env.WECHAT_APP_ID === 'wx6443442c17eb3220');
  check('merchantId', () => /^\d{6,20}$/.test(env.WECHAT_PAY_MCH_ID || ''));
  check('merchantCertificate', () => {
    cert = new crypto.X509Certificate(read('WECHAT_PAY_CERTIFICATE_PATH'));
    return true;
  });
  check('certificateMerchant', () => cert.subject.split('\n').includes(`CN=${env.WECHAT_PAY_MCH_ID}`));
  check('certificateSerial', () => {
    const serial = String(env.WECHAT_PAY_MERCHANT_SERIAL || '');
    const normalized = s => s.toUpperCase().replace(/^0+(?=.)/, '');
    return /^[a-fA-F0-9]+$/.test(serial) && normalized(serial) === normalized(cert.serialNumber);
  });
  check('certificateValidity', () => Date.parse(cert.validFrom) <= now && now < Date.parse(cert.validTo));
  check('merchantPrivateKey', () => {
    key = crypto.createPrivateKey(read('WECHAT_PAY_PRIVATE_KEY_PATH', true));
    return key.asymmetricKeyType === 'rsa' && key.asymmetricKeyDetails.modulusLength >= 2048;
  });
  check('certificatePrivateKeyMatch', () => cert.checkPrivateKey(key));
  check('apiV3Key', () => Buffer.byteLength(read('WECHAT_PAY_API_V3_KEY_PATH', true)) === 32);
  check('wechatPayPublicKeyId', () => /^PUB_KEY_ID_\d+$/.test(env.WECHAT_PAY_PUBLIC_KEY_ID || ''));
  check('wechatPayPublicKey', () => {
    const publicKey = crypto.createPublicKey(read('WECHAT_PAY_PUBLIC_KEY_PATH'));
    return publicKey.asymmetricKeyType === 'rsa' && publicKey.asymmetricKeyDetails.modulusLength >= 2048 &&
      !publicKey.export({ type: 'spki', format: 'der' }).equals(crypto.createPublicKey(key).export({ type: 'spki', format: 'der' }));
  });
  return {
    status: Object.values(checks).every(Boolean) ? 'OFFLINE_MATERIAL_CHECKS_PASS' : 'MATERIALS_NOT_READY',
    checks, networkAccessed: false, moneyMoved: false, configurationModified: false,
    externalChecksRequired: ['official_download_provenance', 'public_key_id_matches_official_download',
      'cloud_secret_delivery', 'merchant_permissions_and_association', 'live_payment_refund_acceptance']
  };
}

if (require.main === module) {
  const report = inspectMaterials();
  console.log(JSON.stringify(report, null, 2));
  if (report.status !== 'OFFLINE_MATERIAL_CHECKS_PASS') process.exitCode = 2;
}
module.exports = { inspectMaterials };
