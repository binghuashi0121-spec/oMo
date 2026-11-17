// Records an externally obtained payer receipt confirmation. Does not move money.
const { STAGING_ENV, reference } = require('../../omo-mqtt-bridge/paymentAcceptance');
const { createPaymentService } = require('../../omo-mqtt-bridge/paymentService');
const { prepareDatabaseCredentials, restrictPaymentDatabase } = require('../../deploy/payment/internal-service/runtime-database');
function validate(input, env) {
  if (input.target !== 'staging' || env.TCB_ENV !== STAGING_ENV || !/^P[a-f0-9]{28}$/.test(input.paymentId || '') ||
      !reference(input.evidenceRef) || !reference(input.operatorRef) || input.confirmPayerReceipt !== true) throw new Error('Explicit staging target, payment ID, payer evidence and operator confirmation required');
}
async function acknowledge(input, { env = process.env, db, cloudbase } = {}) {
  validate(input, env);
  if (!input.apply) return { status: 'DRY_RUN_NO_DATABASE_WRITE', target: 'staging' };
  let credentials;
  try {
    if (!db) {
      credentials = prepareDatabaseCredentials(env);
      const config = { env: STAGING_ENV, timeout: 15000 };
      if (credentials.options) Object.assign(config, credentials.options);
      else if (env.CLOUDBASE_APIKEY) config.accessKey = env.CLOUDBASE_APIKEY;
      else if (env.TENCENTCLOUD_SECRETID && env.TENCENTCLOUD_SECRETKEY) {
        config.secretId = env.TENCENTCLOUD_SECRETID;
        config.secretKey = env.TENCENTCLOUD_SECRETKEY;
        if (env.TENCENTCLOUD_SESSIONTOKEN) config.sessionToken = env.TENCENTCLOUD_SESSIONTOKEN;
      } else throw new Error('Backend cloud credentials required through secure local configuration');
      const sdk = cloudbase || require('../../omo-mqtt-bridge/node_modules/@cloudbase/node-sdk');
      db = sdk.init(config).database();
    }
    const service = createPaymentService({ db: restrictPaymentDatabase(db), provider: { enabled: false }, env, acceptanceOnly: true });
    await service.acknowledgeAcceptanceReceipt(input);
    return { status: 'PAYER_RECEIPT_RECORDED', paymentId: input.paymentId, target: 'staging' };
  } finally {
    credentials?.cleanup();
  }
}

if (require.main === module) {
  const args = process.argv.slice(2), value = key => args.includes(key) ? args[args.indexOf(key) + 1] : undefined;
  const input = { target: value('--target'), paymentId: value('--payment-id'), evidenceRef: value('--evidence-ref'),
    operatorRef: value('--operator-ref'), confirmPayerReceipt: args.includes('--confirm-payer-receipt'), apply: args.includes('--apply') };
  acknowledge(input).then(result => console.log(JSON.stringify(result))).catch(() => { console.error('到账登记失败：核对目标、权限、退款终态和付款人证据；未确认成功时不要启动下一笔'); process.exitCode = 1; });
}
module.exports = { acknowledge, validate };
