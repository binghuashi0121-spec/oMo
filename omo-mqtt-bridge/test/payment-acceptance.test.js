const test = require('node:test');
const assert = require('node:assert/strict');
const { createPaymentService, RULES_VERSION } = require('../paymentService');
const { STAGING_ENV } = require('../paymentAcceptance');
const { memoryDatabase } = require('./payment-memory');
const { acknowledge } = require('../../scripts/payment/acknowledge-receipt');
function fixture(sdkStyle = false, seed = {}, amountFen = 20000) {
  let time = Date.parse('2026-10-20T02:00:00Z'), controls = 0, creations = 0, refunds = 0;
  const db = memoryDatabase(seed, sdkStyle), touches = [];
  const allowed = new Set(['payment_orders', 'payment_refunds', 'payment_transactions', 'payment_customer_locks', 'payment_acceptance_campaigns']);
  function guard(adapter) { return { ...adapter, collection(name) { touches.push(name); assert.ok(allowed.has(name), `Acceptance must not access ${name}`); return adapter.collection(name); } }; }
  const protectedDb = guard(db), run = db.runTransaction.bind(db);
  protectedDb.runTransaction = callback => run(tx => callback(guard(tx)));
  const transactions = {}, refundResults = {};
  const provider = { enabled: true, appId: 'wx6443442c17eb3220', mchId: 'merchant-test',
    async createJsapi(p) { creations++; assert.equal(p.amountFen, amountFen); transactions[p.outTradeNo] ||= { trade_state: 'NOTPAY' }; return { prepay_id: 'test-only' }; },
    buildClientPayment: () => ({ package: 'prepay_id=test-only' }),
    async queryPayment(id) { return transactions[id]; }, async closePayment(id) { transactions[id] = { trade_state: 'CLOSED' }; },
    async requestRefund(p) { refunds++; return refundResults[p.outRefundNo] = { out_trade_no: p.outTradeNo, out_refund_no: p.outRefundNo,
      transaction_id: transactions[p.outTradeNo].transaction_id, refund_id: 'refund-test', status: 'PROCESSING', amount: { total: p.totalFen, refund: p.amountFen, currency: 'CNY' } }; },
    async queryRefund(id) { return refundResults[id]; }
  };
  const env = { TCB_ENV: STAGING_ENV, WECHAT_PAY_LIVE_APPROVED: 'true', WECHAT_PAY_RULES_VERSION: RULES_VERSION,
    WECHAT_PAY_ACCEPT_NEW_ORDERS: 'false', PAYMENT_ACCEPTANCE_ENABLED: 'true', PAYMENT_ACCEPTANCE_OPENIDS: 'user-one',
    PAYMENT_ACCEPTANCE_AUTHORIZATION_REF: 'approved/test-20261020', PAYMENT_ACCEPTANCE_EXPIRES_AT: '2026-10-21T02:00:00Z',
    PAYMENT_ACCEPTANCE_AMOUNT_FEN: String(amountFen) };
  const service = () => createPaymentService({ db: protectedDb, provider, env, now: () => time, identityReady: true, acceptanceOnly: true,
    isVehicleControlReady() { controls++; throw new Error('No vehicle callback allowed'); } });
  const create = (key = 'request-key-one', openid = 'user-one') => service().createAcceptance({ openid, idempotencyKey: key });
  const success = id => transactions[id] = { appid: provider.appId, mchid: provider.mchId, out_trade_no: id, payer: { openid: 'user-one' },
    amount: { total: amountFen, payer_total: amountFen, currency: 'CNY' }, trade_state: 'SUCCESS', trade_type: 'JSAPI', transaction_id: 'tx_' + id };
  const receipt = id => service().acknowledgeAcceptanceReceipt({ paymentId: id, evidenceRef: 'receipt/payer-confirmed', operatorRef: 'operator/approved-person' });
  async function fullRefund(id) { await service().applyPayment(success(id)); await service().sweep(); const r = db.dump().payment_orders[id].refundId;
    await service().applyRefund({ ...refundResults[r], status: 'SUCCESS' }); return r; }
  return { db, protectedDb, env, provider, service, create, success, fullRefund, receipt, touches, refundResults,
    advance: ms => time += ms, stats: () => ({ controls, creations, refunds }) };
}
test('isolated worker and callbacks leave rental payments and refunds untouched', async () => {
  const seed = {
    payment_orders: { rental: { kind: 'deposit', status: 'pending', nextAttemptAt: 0 } },
    payment_refunds: { rentalRefund: { kind: 'deposit', paymentId: 'rental', status: 'requested', nextAttemptAt: 0 } }
  };
  const f = fixture(false, seed);
  await assert.rejects(f.service().applyPayment(f.success('rental')), { code: 'PAYMENT_NOT_FOUND' });
  await assert.rejects(f.service().applyRefund({ out_refund_no: 'rentalRefund' }), { code: 'REFUND_TRANSACTION_MISMATCH' });
  await f.service().processRefund('rentalRefund');
  await f.service().sweep();
  assert.deepEqual(f.db.dump(), seed);
  assert.deepEqual(f.stats(), { controls: 0, creations: 0, refunds: 0 });
});
test('acceptance is default-off, staging-only, allowlisted, time-limited and incompatible with new rentals', async () => {
  for (const patch of [{ PAYMENT_ACCEPTANCE_ENABLED: '' }, { TCB_ENV: 'production' }, { PAYMENT_ACCEPTANCE_OPENIDS: '' },
    { WECHAT_PAY_ACCEPT_NEW_ORDERS: 'true' }, { PAYMENT_ACCEPTANCE_EXPIRES_AT: '2026-10-19T00:00:00Z' }, { PAYMENT_ACCEPTANCE_AUTHORIZATION_REF: '' }]) {
    const f = fixture(); Object.assign(f.env, patch); await assert.rejects(f.create(), { code: 'PAYMENT_ACCEPTANCE_DISABLED' }); assert.equal(f.stats().creations, 0);
  }
  const f = fixture(); await assert.rejects(f.create(undefined, 'user-two'), { code: 'PAYMENT_ACCEPTANCE_FORBIDDEN' });
  assert.equal(f.service().enabled, false); await assert.rejects(f.service().create({}), { code: 'PAYMENT_NEW_ORDERS_PAUSED' });
});
test('concurrent create, payment and refund notifications use one order/refund and NEVER touch vehicles or trips', async () => {
  const f = fixture(); const [a,b] = await Promise.all([f.create(),f.create()]); assert.equal(a.paymentId, b.paymentId);
  assert.equal(a.kind, 'payment_acceptance'); assert.equal(a.trip, null); assert.equal(a.amountFen,20000);
  await Promise.all([f.service().applyPayment(f.success(a.paymentId)),f.service().applyPayment(f.success(a.paymentId))]);
  await f.service().sweep(); const p = f.db.dump().payment_orders[a.paymentId]; assert.equal(p.fulfillmentStatus,'refund_pending');
  assert.equal(Object.keys(f.db.dump().payment_refunds).length,1); assert.equal(f.stats().refunds,1);
  await f.service().applyRefund({...f.refundResults[p.refundId],status:'SUCCESS'});
  await f.service().applyRefund({...f.refundResults[p.refundId],status:'PROCESSING'});
  assert.equal((await f.service().sync(a.paymentId,'user-one')).refundStatus,'success'); assert.equal(f.stats().controls,0);
  assert.ok(!f.touches.some(n=>['vehicles','trips','trip_runtime','trip_settlements','payment_command_claims'].includes(n)));
  await assert.rejects(f.service().assertPaidTrip({_id:'forged',paymentId:a.paymentId,openid:'user-one'}), {code:'PAYMENT_REQUIRED'});
});
test('restart/weak network reuses same payment ID; identity, amount and currency tampering never refunds', async () => {
  const f=fixture(), original=f.provider.createJsapi; f.provider.createJsapi=async p=>{await original(p);throw new Error('network lost');};
  await assert.rejects(f.create()); const p=await f.service().acceptanceActive('user-one');f.provider.createJsapi=original;
  assert.equal((await f.service().retry(p.paymentId,'user-one')).paymentId,p.paymentId);
  const good=f.success(p.paymentId);
  for(const patch of [{payer:{openid:'other'}},{amount:{total:1,payer_total:1,currency:'CNY'}},{amount:{total:20000,payer_total:20000,currency:'USD'}}]) await assert.rejects(f.service().applyPayment({...good,...patch}),{code:'PAYMENT_TRANSACTION_MISMATCH'});
  await assert.rejects(f.service().acceptanceOwned(p.paymentId,'user-two'),{code:'PAYMENT_ACCEPTANCE_FORBIDDEN'});
  assert.equal(Object.keys(f.db.dump().payment_refunds||{}).length,0);
});
test('second order needs full refund AND payer receipt; campaign caps two orders and 400 yuan under concurrency', async () => {
  const f=fixture(),p=await f.create();await assert.rejects(f.create('request-key-two'),{code:'PAYMENT_ACCEPTANCE_RECEIPT_REQUIRED'});
  await assert.rejects(f.receipt(p.paymentId),{code:'PAYMENT_ACCEPTANCE_RECEIPT_REQUIRED'});
  await f.fullRefund(p.paymentId);await assert.rejects(f.create('request-key-two'),{code:'PAYMENT_ACCEPTANCE_RECEIPT_REQUIRED'});
  await f.receipt(p.paymentId);f.advance(1000);
  const results=await Promise.allSettled([f.create('request-key-two'),f.create('request-key-three')]);assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
  const second=results.find(x=>x.status==='fulfilled').value;await f.fullRefund(second.paymentId);await f.receipt(second.paymentId);
  await assert.rejects(f.create('request-key-four'),{code:'PAYMENT_ACCEPTANCE_LIMIT'});
  assert.equal(Object.values(f.db.dump().payment_orders).reduce((sum,p)=>sum+p.amountFen,0),40000);
  assert.equal((await f.service().acceptanceActive('user-one')).paymentId,second.paymentId);
});
test('cancel, timeout and delayed success never touch vehicle collections; late payment gets full refund', async () => {
  const f=fixture(),p=await f.create();await f.service().close(p.paymentId,'user-one');
  assert.equal((await f.service().acceptanceActive('user-one')).status,'closed');await f.fullRefund(p.paymentId);assert.equal(f.stats().controls,0);
  const other=fixture(),pending=await other.create();other.advance(601000);await other.service().sweep();assert.equal(other.db.dump().payment_orders[pending.paymentId].status,'closed');
});
test('pausing acceptance or expired approval keeps existing refunds/query operational; failures block another payment', async () => {
  const f=fixture(),p=await f.create();await f.service().applyPayment(f.success(p.paymentId));f.env.PAYMENT_ACCEPTANCE_ENABLED='false';f.advance(2*86400000);
  const fail=f.provider.requestRefund;f.provider.requestRefund=async()=>{throw new Error('network lost');};await f.service().sweep();
  assert.equal(f.db.dump().payment_orders[p.paymentId].refundStatus,'requested');await assert.rejects(f.create('request-key-two'));
  f.provider.requestRefund=fail;f.advance(61000);await f.service().sweep();const r=f.db.dump().payment_orders[p.paymentId].refundId;
  await f.service().applyRefund({...f.refundResults[r],status:'ABNORMAL'});assert.equal((await f.service().acceptanceActive('user-one')).refundStatus,'failed');
  await assert.rejects(f.receipt(p.paymentId),{code:'PAYMENT_ACCEPTANCE_RECEIPT_REQUIRED'});
  await f.service().applyRefund({...f.refundResults[r],status:'SUCCESS'});assert.equal((await f.service().sync(p.paymentId,'user-one')).refundStatus,'success');
});
test('a one-yuan refund with insufficient funds retries the original refund while ordering stays paused', async () => {
  const f = fixture(true, {}, 100);
  const first = await f.create();
  const notification = f.success(first.paymentId);
  await f.service().applyPayment(notification);
  f.env.PAYMENT_ACCEPTANCE_ENABLED = 'false';
  const originalRequest = f.provider.requestRefund;
  const requests = [];
  f.provider.requestRefund = async args => {
    requests.push(args);
    if (requests.length === 1) throw Object.assign(new Error('Simulated insufficient funds'), { code: 'NOT_ENOUGH' });
    return originalRequest(args);
  };

  await f.service().sweep();
  const refundId = f.db.dump().payment_orders[first.paymentId].refundId;
  const pending = f.db.dump().payment_refunds[refundId];
  assert.equal(pending.status, 'requested');
  assert.equal(pending.lastErrorCode, 'NOT_ENOUGH');
  assert.equal(f.db.dump().payment_orders[first.paymentId].receiptConfirmedAt, undefined);
  await assert.rejects(f.create('request-key-two'), { code: 'PAYMENT_ACCEPTANCE_DISABLED' });
  await assert.rejects(f.receipt(first.paymentId), { code: 'PAYMENT_ACCEPTANCE_RECEIPT_REQUIRED' });
  await f.service().applyPayment(notification);
  await f.service().sweep();
  assert.equal(requests.length, 1, 'the retry interval must not be skipped');

  f.advance(61000);
  await f.service().sweep();
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1], requests[0]);
  assert.equal(requests[1].outRefundNo, refundId);
  assert.equal(requests[1].amountFen, 100);
  const success = { ...f.refundResults[refundId], status: 'SUCCESS' };
  await f.service().applyRefund(success);
  await f.service().applyRefund(success);
  assert.deepEqual(Object.keys(f.db.dump().payment_refunds), [refundId]);
  assert.equal((await f.service().acceptanceActive('user-one')).refundStatus, 'success');
  assert.equal(f.db.dump().payment_orders[first.paymentId].receiptConfirmedAt, undefined);
  assert.equal(Object.keys(f.db.dump().payment_orders).length, 1);
  assert.equal(f.stats().controls, 0);
});
test('actual SDK transaction adapter supports acceptance and receipt; operator tool is dry-run by default', async () => {
  const f=fixture(true),p=await f.create();await f.fullRefund(p.paymentId);
  const input={target:'staging',paymentId:p.paymentId,evidenceRef:'receipt/confirmed',operatorRef:'operator/approved',confirmPayerReceipt:true};
  assert.equal((await acknowledge(input,{env:f.env,db:f.protectedDb})).status,'DRY_RUN_NO_DATABASE_WRITE');
  assert.equal(f.db.dump().payment_orders[p.paymentId].receiptConfirmedAt,undefined);
  assert.equal((await acknowledge({...input,apply:true},{env:f.env,db:f.protectedDb})).status,'PAYER_RECEIPT_RECORDED');
  await assert.rejects(acknowledge({...input,target:'production',apply:true},{env:f.env,db:f.protectedDb}));
});
test('changing authorization policy within the same campaign cannot reset limits', async () => {
  const f=fixture(),p=await f.create();await f.fullRefund(p.paymentId);await f.receipt(p.paymentId);
  f.env.PAYMENT_ACCEPTANCE_EXPIRES_AT='2026-10-22T02:00:00Z';await assert.rejects(f.create('request-key-two'),{code:'PAYMENT_ACCEPTANCE_POLICY_CHANGED'});
});
test('receipt evidence is immutable and cannot be replaced after confirmation',async()=>{
  const f=fixture(),p=await f.create();await f.fullRefund(p.paymentId);await f.receipt(p.paymentId);await f.receipt(p.paymentId);
  await assert.rejects(f.service().acknowledgeAcceptanceReceipt({paymentId:p.paymentId,evidenceRef:'receipt/replacement',operatorRef:'operator/another'}),{code:'PAYMENT_ACCEPTANCE_RECEIPT_CONFLICT'});
});

test('one-yuan campaign persists a two-yuan ceiling and survives default restoration for refunds', async () => {
  const f = fixture(true, {}, 100);
  assert.deepEqual(f.service().acceptanceConfig('user-one'), { enabled: true, amountFen: 100, maximumOrders: 2, maximumTotalFen: 200 });
  assert.equal(f.service().config().depositAmountFen, 20000);
  const first = await f.create();
  assert.equal(first.amountFen, 100);
  await f.fullRefund(first.paymentId);
  await assert.rejects(f.create('request-key-two'), { code: 'PAYMENT_ACCEPTANCE_RECEIPT_REQUIRED' });
  await f.receipt(first.paymentId);
  const attempts = await Promise.allSettled([f.create('request-key-two'), f.create('request-key-three')]);
  assert.equal(attempts.filter(r => r.status === 'fulfilled').length, 1);
  const second = attempts.find(r => r.status === 'fulfilled').value;
  f.env.PAYMENT_ACCEPTANCE_AMOUNT_FEN = '20000';
  f.env.PAYMENT_ACCEPTANCE_ENABLED = 'false';
  await f.fullRefund(second.paymentId);
  await f.receipt(second.paymentId);
  const campaign = Object.values(f.db.dump().payment_acceptance_campaigns)[0];
  assert.equal(campaign.amountFen, 100);
  assert.equal(campaign.totalAmountFen, 200);
  assert.equal(campaign.maximumTotalFen, 200);
  assert.equal(Object.values(f.db.dump().payment_refunds).reduce((sum, r) => sum + r.amountFen, 0), 200);
  f.env.PAYMENT_ACCEPTANCE_ENABLED = 'true';
  await assert.rejects(f.create('request-key-four'), { code: 'PAYMENT_ACCEPTANCE_POLICY_CHANGED' });
  f.env.PAYMENT_ACCEPTANCE_AMOUNT_FEN = '100';
  await assert.rejects(f.create('request-key-four'), { code: 'PAYMENT_ACCEPTANCE_LIMIT' });
});

test('invalid amount settings fail closed and cannot change an existing idempotent payment', async () => {
  for (const value of ['', '1', '200', '100.0', '1e2', ' 100', '40000']) {
    const f = fixture();
    f.env.PAYMENT_ACCEPTANCE_AMOUNT_FEN = value;
    await assert.rejects(f.create(), { code: 'PAYMENT_ACCEPTANCE_DISABLED' });
    assert.equal(f.service().acceptanceConfig('user-one').enabled, false);
    assert.equal(f.stats().creations, 0);
  }
  const f = fixture(false, {}, 100);
  const payment = await f.create();
  f.env.PAYMENT_ACCEPTANCE_AMOUNT_FEN = '20000';
  await assert.rejects(f.create(), { code: 'PAYMENT_ACCEPTANCE_POLICY_CHANGED' });
  assert.equal((await f.service().acceptanceOwned(payment.paymentId, 'user-one')).amountFen, 100);
});

test('legacy campaigns without stored amount fields retain their 200-yuan limits', async () => {
  const original = fixture();
  const first = await original.create();
  await original.fullRefund(first.paymentId);
  await original.receipt(first.paymentId);
  const seed = original.db.dump();
  const campaign = Object.values(seed.payment_acceptance_campaigns)[0];
  for (const field of ['amountFen', 'maximumOrders', 'maximumTotalFen', 'totalAmountFen']) delete campaign[field];
  const f = fixture(true, seed);
  delete f.env.PAYMENT_ACCEPTANCE_AMOUNT_FEN;
  const second = await f.create('request-key-two');
  assert.equal(second.amountFen, 20000);
  assert.equal(Object.values(f.db.dump().payment_acceptance_campaigns)[0].totalAmountFen, 40000);
});

test('closed unpaid orders still consume their campaign allocation', async () => {
  const f = fixture(false, {}, 100);
  const payment = await f.create();
  await f.service().close(payment.paymentId, 'user-one');
  const campaign = Object.values(f.db.dump().payment_acceptance_campaigns)[0];
  assert.equal(campaign.orderCount, 1);
  assert.equal(campaign.totalAmountFen, 100);
  await assert.rejects(f.create('request-key-two'), { code: 'PAYMENT_ACCEPTANCE_RECEIPT_REQUIRED' });
});
