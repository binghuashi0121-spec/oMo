'use strict';
// This operator-only CLI is intentionally not packaged in the cloud function.
const { operate } = require('./operator');
const { cloudStore } = require('./store');
const { ENV } = require('./cashier');
const { createWechatPayProvider } = require('../../../omo-mqtt-bridge/wechatPayProvider');

async function main(args, env) {
  const [action, outTradeNo] = args;
  if (args.length !== 2 || !['read-payment','refund-after-web-confirmed','read-refund','confirm-payer-receipt'].includes(action) ||
      !/^OC[a-f0-9]{24}$/.test(outTradeNo)) throw new Error('Usage: operator-cli <action> <exact merchant order number>');
  const sdk = require('../../../omo-mqtt-bridge/node_modules/@cloudbase/node-sdk');
  if (!env.TENCENTCLOUD_SECRETID || !env.TENCENTCLOUD_SECRETKEY || !env.TENCENTCLOUD_SESSIONTOKEN) throw new Error('Target company CLI session required');
  const db = sdk.init({ env:ENV, region:'ap-shanghai', secretId:env.TENCENTCLOUD_SECRETID, secretKey:env.TENCENTCLOUD_SECRETKEY,
    sessionToken:env.TENCENTCLOUD_SESSIONTOKEN, timeout:15000 }).database();
  return operate({ store:cloudStore(db), env, provider:createWechatPayProvider({env}), action, outTradeNo });
}
if (require.main === module) main(process.argv.slice(2),process.env).then(x => console.log(JSON.stringify(x))).catch(e => {
  console.error(e.detail || 'OPERATOR_REQUEST_NOT_CONFIRMED'); process.exitCode=1;
});
module.exports = { main };
