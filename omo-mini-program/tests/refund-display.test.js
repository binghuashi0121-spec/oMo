const test=require('node:test');const assert=require('node:assert/strict');
const {refundDisplay}=require('../utils/refundDisplay');
test('calculated refund and old timestamps never prove real refund success',()=>{
  const trip={paymentProvider:'wechat',transactionId:'wx-real'};
  const s={paymentProvider:'wechat',refundAmountFen:18000,refundStatus:'requested',refundTime:'2026-10-15'};
  assert.equal(refundDisplay(s,trip).time,null);assert.match(refundDisplay(s,trip).label,/处理中/);
  assert.equal(refundDisplay({...s,refundStatus:'success'},trip).time,'2026-10-15');
});
test('historical demo stays visibly demo and has no fabricated transaction',()=>{
  const result=refundDisplay({paymentStatus:'demo_paid',settlementStatus:'refunded',refundTime:'2026-10-06'},{});
  assert.equal(result.real,false);assert.equal(result.time,null);assert.match(result.transactionId,/无微信流水/);
});
