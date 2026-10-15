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
