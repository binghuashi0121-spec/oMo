'use strict';

const { createPrivateKey, createPublicKey } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const materials = [
  ['WECHAT_PAY_PRIVATE_KEY_B64', 'WECHAT_PAY_PRIVATE_KEY_PATH', 'merchant-private.pem'],
  ['WECHAT_PAY_API_V3_KEY_B64', 'WECHAT_PAY_API_V3_KEY_PATH', 'api-v3-key'],
  ['WECHAT_PAY_PUBLIC_KEY_B64', 'WECHAT_PAY_PUBLIC_KEY_PATH', 'wechatpay-public.pem']
];

function prepareRuntimeSecrets(env = process.env) {
  const runtimeEnv = { ...env };
  if (!materials.some(([source]) => env[source])) {
    return { env: runtimeEnv, ready: false, cleanup() {} };
  }
  let directory;
  const cleanup = () => { if (directory) fs.rmSync(directory, { recursive: true, force: true }); };
  try {
    const decoded = materials.map(([source, destination]) => {
      const encoded = env[source];
      if (!encoded || env[destination] || typeof encoded !== 'string' || encoded.length > 24000) throw new Error();
      const bytes = Buffer.from(encoded, 'base64');
      if (!bytes.length || bytes.toString('base64') !== encoded) throw new Error();
      return bytes;
    });
    const privateKey = createPrivateKey(decoded[0]);
    if (decoded[2].toString('utf8').includes('PRIVATE KEY')) throw new Error();
    const publicKey = createPublicKey(decoded[2]);
    if (decoded[1].length !== 32 || privateKey.asymmetricKeyType !== 'rsa' || publicKey.asymmetricKeyType !== 'rsa' ||
        privateKey.asymmetricKeyDetails.modulusLength < 2048 || publicKey.asymmetricKeyDetails.modulusLength < 2048) throw new Error();
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'omo-payment-secrets-'));
    fs.chmodSync(directory, 0o700);
    materials.forEach(([source, destination, filename], index) => {
      const target = path.join(directory, filename);
      fs.writeFileSync(target, decoded[index], { mode: 0o600, flag: 'wx' });
      runtimeEnv[destination] = target;
      delete runtimeEnv[source];
    });
    return { env: runtimeEnv, ready: true, cleanup };
  } catch {
    cleanup();
    throw new Error('PAYMENT_RUNTIME_SECRET_CONFIGURATION_INVALID');
  }
}

module.exports = { prepareRuntimeSecrets };
