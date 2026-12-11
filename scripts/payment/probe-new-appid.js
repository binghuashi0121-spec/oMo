'use strict';

// A single new-AppID JSAPI order. This tool never builds client payment parameters.
const crypto = require('node:crypto');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const { inspectMaterials } = require('./inspect-materials');
const { createWechatPayProvider } = require('../../omo-mqtt-bridge/wechatPayProvider');

const APP_ID = 'wx5a2a75a6b09155e7';
const ENV_ID = 'omo-new-staging-d8fzvpuu8a129872';
const ACCEPTANCE_BATCH = 'omo-native-acceptance-20261209-v1';
const requireBridge = createRequire(path.resolve(__dirname, '../../omo-mqtt-bridge/package.json'));
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const fail = code => { throw Object.assign(new Error(code), { probeCode: code }); };

function checkTarget(env) {
  if (env.TCB_ENV !== ENV_ID || env.WECHAT_APP_ID !== APP_ID ||
      (env.CLOUDBASE_ENV_ID && env.CLOUDBASE_ENV_ID !== ENV_ID)) fail('WRONG_TARGET');
  const merchant = env.OMO_BINDING_EXPECTED_MCH_ID;
  if (!/^\d{6,20}$/.test(merchant || '') || !merchant.endsWith('7396') ||
      env.WECHAT_PAY_MCH_ID !== merchant) fail('MERCHANT_MISMATCH');
  const origin = env.OMO_BINDING_CALLBACK_ORIGIN;
  for (const [name, kind] of [['WECHAT_PAY_NOTIFY_URL', 'payment'], ['WECHAT_PAY_REFUND_NOTIFY_URL', 'refund']]) {
    let url;
    try { url = new URL(env[name]); } catch { fail('CALLBACK_TARGET_UNCONFIRMED'); }
    if (url.protocol !== 'https:' || url.origin !== origin || url.username || url.password || url.hash || url.search ||
        !url.pathname.endsWith('/payment/notify/' + kind)) fail('CALLBACK_TARGET_UNCONFIRMED');
  }
  return merchant;
}

function probeInputs(env) {
  const merchant = checkTarget(env);
  const tripOrderNo = env.OMO_BINDING_VERIFIED_TRIP_ORDER_NO;
  if (typeof tripOrderNo !== 'string' || !/^OM\d{16}$/.test(tripOrderNo)) fail('VERIFIED_TRIP_ORDER_REQUIRED');
  const directory = env.OMO_BINDING_STATE_DIR;
  // Reuse the same private path across checkouts to retain the one-attempt markers.
  if (typeof directory !== 'string' || !path.isAbsolute(directory)) fail('STATE_DIRECTORY_REQUIRED');
  return { merchant, tripOrderNo, directory };
}

function one(result) {
  const rows = result?.data;
  if (Array.isArray(rows)) return rows.length === 1 ? rows[0] : null;
  return rows || null;
}

async function readPayer(db, tripOrderNo) {
  // Verify the explicitly supplied phone-created order against the approved simulation batch.
  const trip = one(await db.collection('trips').where({ orderNo: tripOrderNo }).field({
    orderNo: true, openid: true, userId: true, appId: true, status: true, simulation: true, acceptanceBatchId: true
  }).limit(2).get());
  if (trip?.orderNo !== tripOrderNo || trip.appId !== APP_ID || trip.status !== 'cancelled' ||
      trip.simulation !== true || trip.acceptanceBatchId !== ACCEPTANCE_BATCH ||
      !/^[\w-]{8,128}$/.test(trip.openid || '') ||
      trip.userId !== hash(JSON.stringify([APP_ID, trip.openid])).slice(0, 24)) fail('PAYER_NOT_VERIFIED');
  const account = one(await db.collection('User').doc(trip.userId).field({
    appId: true, openid: true, status: true
  }).get());
  if (account?.appId !== APP_ID || account.openid !== trip.openid || account.status !== 'active') fail('PAYER_NOT_VERIFIED');
  return account.openid;
}

function openState(directory, orderNo) {
  fs.mkdirSync(directory, { mode: 0o700, recursive: true });
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077)) fail('STATE_DIRECTORY_UNSAFE');
  const marker = name => path.join(directory, orderNo + '.' + name);
  return {
    has(name) { return fs.existsSync(marker(name)); },
    add(name) {
      // Atomic across parallel runs. Flush the create claim before any request can leave the machine.
      let file;
      try { file = fs.openSync(marker(name), 'wx', 0o600); }
      catch (error) { if (error.code === 'EEXIST') return false; throw error; }
      try { fs.fsyncSync(file); } finally { fs.closeSync(file); }
      const dir = fs.openSync(directory, 'r');
      try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
      return true;
    }
  };
}

function safeWeChatCode(error) {
  // The adapter attaches HTTP status and merchant API codes only after response signature verification.
  return Number.isInteger(error?.status) && /^[A-Z][A-Z0-9_]{1,60}$/.test(error?.code) ? error.code : 'RESPONSE_UNCONFIRMED';
}

async function probe({ env, db, provider, now = Date.now }) {
  const { merchant, tripOrderNo, directory } = probeInputs(env);
  if (!provider.enabled || provider.appId !== APP_ID || provider.mchId !== merchant) fail('PROVIDER_MISMATCH');
  const openid = await readPayer(db, tripOrderNo);
  // A fixed campaign and order number also defend against restarts from a different checkout.
  const orderNo = 'B' + hash([ENV_ID, APP_ID, merchant, '20261211-no-pay-single'].join(':')).slice(0, 29);
  const state = openState(directory, orderNo);
  const lookup = async () => {
    let order;
    try { order = await provider.queryPayment(orderNo); }
    catch (error) { if (safeWeChatCode(error) === 'ORDER_NOT_EXIST' && error.status === 404) return null; throw error; }
    if (order?.appid !== APP_ID || order.mchid !== merchant || order.out_trade_no !== orderNo ||
        (order.trade_type !== undefined && order.trade_type !== 'JSAPI') ||
        (order.amount !== undefined && (order.amount?.total !== 100 || order.amount.currency !== 'CNY')) ||
        (order.payer?.openid !== undefined && order.payer.openid !== openid)) fail('REMOTE_ORDER_MISMATCH');
    return order;
  };
  let order = await lookup();
  let createCode;
  if (!order && state.add('attempted')) {
    try {
      const result = await provider.createJsapi({ outTradeNo: orderNo, amountFen: 100, openid,
        description: '鸥眸景区共享车支付关联验证（不付款）', expiresAt: now() + 15 * 60 * 1000 });
      if (typeof result?.prepay_id !== 'string' || !result.prepay_id.trim()) fail('PREPAY_RESPONSE_INVALID');
      state.add('prepay-verified');
    } catch (error) { createCode = error.probeCode || safeWeChatCode(error); }
    // After a lost response the remote order may already exist. Never send a second create.
    order = await lookup();
  }
  if (!order) return { status: 'NO_REMOTE_ORDER_OBSERVED', ...(createCode ? { createCode } : {}),
    signedPrepay: state.has('prepay-verified') };
  if (order.trade_state === 'NOTPAY') {
    try { await provider.closePayment(orderNo); }
    catch (error) {
      const closeCode = safeWeChatCode(error);
      order = await lookup();
      if (order?.trade_state === 'NOTPAY') return { status: 'CLOSE_PENDING', closeCode, signedPrepay: state.has('prepay-verified') };
    }
    if (order?.trade_state === 'NOTPAY') order = await lookup();
  }
  if (order?.trade_state !== 'CLOSED') {
    const known = ['NOTPAY', 'USERPAYING', 'SUCCESS', 'REFUND', 'REVOKED', 'PAYERROR'];
    return { status: 'REMOTE_ORDER_NOT_CLOSED', remoteState: known.includes(order?.trade_state) ? order.trade_state : 'UNKNOWN',
      signedPrepay: state.has('prepay-verified') };
  }
  state.add('closed');
  return { status: 'REMOTE_CLOSED', signedPrepay: state.has('prepay-verified') };
}

function targetDatabase(env) {
  const options = { env: ENV_ID, timeout: 15000 };
  if (env.CLOUDBASE_APIKEY) options.accessKey = env.CLOUDBASE_APIKEY;
  else if (env.TENCENTCLOUD_SECRETID && env.TENCENTCLOUD_SECRETKEY) {
    Object.assign(options, { secretId: env.TENCENTCLOUD_SECRETID, secretKey: env.TENCENTCLOUD_SECRETKEY });
    if (env.TENCENTCLOUD_SESSIONTOKEN) options.sessionToken = env.TENCENTCLOUD_SESSIONTOKEN;
  } else fail('TARGET_DB_CREDENTIALS_UNAVAILABLE');
  return requireBridge('@cloudbase/node-sdk').init(options).database();
}

async function main(argv, env) {
  if (argv.length !== 1 || argv[0] !== '--single-unpaid-100-fen') fail('EXPLICIT_SINGLE_UNPAID_MODE_REQUIRED');
  probeInputs(env);
  const checks = inspectMaterials(env).checks;
  // inspectMaterials.appId checks the legacy app; target identity is pinned above.
  const missing = Object.keys(checks).filter(key => key !== 'appId' && !checks[key]);
  if (missing.length) fail('MATERIALS_NOT_READY_' + missing.join('_'));
  const provider = createWechatPayProvider({ env });
  return probe({ env, db: targetDatabase(env), provider });
}

if (require.main === module) main(process.argv.slice(2), process.env).then(result => {
  console.log(JSON.stringify(result));
  if (result.status !== 'REMOTE_CLOSED' || !result.signedPrepay) process.exitCode = 2;
}).catch(error => {
  console.log(JSON.stringify({ status: error.probeCode || safeWeChatCode(error) }));
  process.exitCode = 2;
});

module.exports = { APP_ID, ENV_ID, checkTarget, readPayer, probe, main };
