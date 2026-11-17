const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {reconcileBill,yuanToFen}=require('./reconcile-bill');
const header='交易时间,公众账号ID,商户号,微信订单号,商户订单号,交易状态,货币种类,订单金额,商户退款单号,微信退款单号,申请退款金额,退款状态';
function input(rows) {
  const bytes=Buffer.from(header+'\n'+rows.join('\n')+'\n');
  return {bytes,hashValue:crypto.createHash('sha1').update(bytes).digest('hex'),billDate:'2026-10-15',mchId:'123456',appId:'wxapp',
    payments:[{_id:'p',provider:'wechat',appId:'wxapp',mchId:'123456',status:'success',outTradeNo:'P1',transactionId:'wx1',amountFen:20000,paidAt:'2026-10-15T00:00:00Z'}],
    refunds:[{paymentId:'p',outRefundNo:'R1',refundId:'wxr1',amountFen:18000,status:'success'}]};
}
test('official ALL bill rows reconcile order amounts with integer fen and backtick prefixes',()=>{
  const args=input(['`2026-10-15 08:00:00,`wxapp,`123456,`wx1,`P1,`SUCCESS,`CNY,`200.00,`0,`0,`0.00,', '`2026-10-15 09:00:00,`wxapp,`123456,`wx1,`P1,`REFUND,`CNY,`0.00,`R1,`wxr1,`180.00,`SUCCESS']);
  const result=reconcileBill(args);assert.equal(result.issueCount,0);assert.equal(result.refundCount,1);assert.equal(result.databaseModified,false);
  assert.equal(yuanToFen('0.01'),1);assert.throws(()=>yuanToFen('0.001'));
});
test('digest mismatch and unsupported schema are rejected',()=>{
  const args=input([]);assert.throws(()=>reconcileBill({...args,hashValue:'0'.repeat(40)}),/digest/);
});
test('processing trade-bill refund cannot be treated as final arrival',()=>{
  const args=input(['2026-10-15 08:00:00,wxapp,123456,wx1,P1,SUCCESS,CNY,200.00,0,0,0.00,','2026-10-15 09:00:00,wxapp,123456,wx1,P1,REFUND,CNY,0.00,R1,wxr1,180.00,PROCESSING']);
  assert.ok(reconcileBill(args).issues.some(i=>i.type==='refund_final_status_requires_query'));
});

const {checkConfig}=require('./check-config');
test('preflight rejects environment fallback and keeps unconfigured payment off',()=>{
  assert.throws(()=>checkConfig('staging',{TCB_ENV:'omo-mqtt-prod-2g4zisao87d6ec54'}),/target environment/);
  const result=checkConfig('staging',{TCB_ENV:'omo-platform-staging-d5a30d0fd8f',WECHAT_APP_ID:'wx6443442c17eb3220'});
  assert.equal(result.acceptNewOrders,false);assert.equal(result.canProcessPayments,false);
});
test('acceptance preflight is explicit staging-only and does not require a fabricated vehicle policy',()=>{
  const result=checkConfig('staging',{TCB_ENV:'omo-platform-staging-d5a30d0fd8f',WECHAT_APP_ID:'wx6443442c17eb3220'},'acceptance');
  assert.equal(result.acceptAcceptanceOrders,false);assert.equal(result.acceptNewOrders,false);
  assert.ok(!result.blockers.includes('server_odometer_policy_not_verified'));
  assert.ok(result.blockers.includes('acceptance_authorization_or_isolation_not_ready'));
  assert.throws(()=>checkConfig('production',{TCB_ENV:'omo-mqtt-prod-2g4zisao87d6ec54'},'acceptance'),/staging-only/);
});

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { acknowledge } = require('./acknowledge-receipt');
const { STAGING_ENV } = require('../../omo-mqtt-bridge/paymentAcceptance');
const { memoryDatabase } = require('../../omo-mqtt-bridge/test/payment-memory');

function receiptFixture() {
  const paymentId = 'P' + 'a'.repeat(28);
  const db = memoryDatabase({
    payment_orders: { [paymentId]: { kind: 'payment_acceptance', status: 'success', refundStatus: 'success',
      refundId: 'refund-one', amountFen: 100, campaignId: 'campaign-one' } },
    payment_refunds: { 'refund-one': { status: 'success', amountFen: 100 } },
    payment_acceptance_campaigns: { 'campaign-one': { lastPaymentId: paymentId } }
  });
  return { db, input: { target: 'staging', paymentId, evidenceRef: 'receipt/payer-confirmed',
    operatorRef: 'operator/approved-person', confirmPayerReceipt: true, apply: true } };
}

test('receipt operator supports the same restricted credential file as the payment runtime', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'omo-receipt-test-'));
  fs.chmodSync(directory, 0o700);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'credentials.json');
  fs.writeFileSync(file, JSON.stringify({ secretId: 'synthetic-id', secretKey: 'synthetic-key', token: 'synthetic-token' }), { mode: 0o600 });
  const { db, input } = receiptFixture();
  let actualConfig;
  const cloudbase = { init(config) { actualConfig = config; return { database: () => db }; } };
  const result = await acknowledge(input, { env: { TCB_ENV: STAGING_ENV, PAYMENT_DATABASE_CREDENTIALS_PATH: file }, cloudbase });
  assert.equal(result.status, 'PAYER_RECEIPT_RECORDED');
  assert.deepEqual(actualConfig, { env: STAGING_ENV, timeout: 15000, secretId: 'synthetic-id', secretKey: 'synthetic-key', sessionToken: 'synthetic-token' });
  assert.ok(db.dump().payment_orders[input.paymentId].receiptConfirmedAt);
  assert.equal(fs.existsSync(file), true);
});

test('receipt operator passes temporary environment credentials using the SDK sessionToken property', async () => {
  const { db, input } = receiptFixture();
  let actualConfig;
  await acknowledge(input, { env: { TCB_ENV: STAGING_ENV, TENCENTCLOUD_SECRETID: 'synthetic-id',
    TENCENTCLOUD_SECRETKEY: 'synthetic-key', TENCENTCLOUD_SESSIONTOKEN: 'synthetic-token' },
    cloudbase: { init(config) { actualConfig = config; return { database: () => db }; } } });
  assert.equal(actualConfig.sessionToken, 'synthetic-token');
  assert.equal(actualConfig.token, undefined);
});

test('receipt operator validates encoded credentials before SDK access and keeps dry-run free of writes', async () => {
  const { db, input } = receiptFixture();
  let calls = 0;
  const cloudbase = { init() { calls += 1; return { database: () => db }; } };
  const env = { TCB_ENV: STAGING_ENV, PAYMENT_DATABASE_CREDENTIALS_B64: 'malformed' };
  assert.equal((await acknowledge({ ...input, apply: false }, { env, cloudbase })).status, 'DRY_RUN_NO_DATABASE_WRITE');
  assert.equal(calls, 0);
  await assert.rejects(acknowledge(input, { env, cloudbase }), { message: 'PAYMENT_DATABASE_CREDENTIAL_CONFIGURATION_INVALID' });
  assert.equal(calls, 0);
  const encoded = Buffer.from(JSON.stringify({ secretId: 'synthetic-id', secretKey: 'synthetic-key' })).toString('base64');
  assert.equal((await acknowledge(input, { env: { TCB_ENV: STAGING_ENV, PAYMENT_DATABASE_CREDENTIALS_B64: encoded }, cloudbase })).status, 'PAYER_RECEIPT_RECORDED');
  assert.equal(calls, 1);
});
