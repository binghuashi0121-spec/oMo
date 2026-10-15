const test=require('node:test');
const assert=require('node:assert/strict');
const {createPaymentFlow,canEnterTrip,paymentStatusText}=require('../utils/paymentFlow');
function fixture({cashierError=false,queryStatus='success',existing=null}={}) {
  let current=existing;const calls=[], counts={cashier:0};
  const flow=createPaymentFlow({makeKey:()=> 'stable-key-123',requestPayment:async()=>{counts.cashier++;if(cashierError)throw new Error('cancel or weak network');},callBridge:async request=>{
    calls.push(request);
    let data;
    if(request.path==='/payment/config')data={enabled:true};
    else if(request.path==='/payment/active')data=current;
    else if(request.path==='/payment/orders')data=current={paymentId:'p',ugvID:'OMO_0008',status:'pending',clientPayment:{package:'prepay_id=test'}};
    else if(request.path.endsWith('/retry'))data=current={...current,clientPayment:{package:'prepay_id=test'}};
    else if(request.path.endsWith('/close'))data={...current,status:'closed'};
    else if(request.path.includes('?sync=1'))data={...current,status:queryStatus,fulfillmentStatus:queryStatus==='success'?'ready':'reserved',trip:queryStatus==='success'?{tripId:'t',status:'waiting_pickup'}:null};
    return {code:0,data};
  }});
  return {flow,calls,counts};
}
test('concurrent clicks create/pay only once; sends no identity or client amount',async()=>{
  const f=fixture();const [a,b]=await Promise.all([f.flow.pay('OMO_0008'),f.flow.pay('OMO_0008')]);
  assert.deepEqual(a,b);assert.equal(f.counts.cashier,1);
  const creates=f.calls.filter(c=>c.path==='/payment/orders');assert.equal(creates.length,1);assert.deepEqual(creates[0].data,{ugvID:'OMO_0008',idempotencyKey:'stable-key-123'});
});
test('client success cannot unlock while server pending',async()=>{
  const f=fixture({queryStatus:'pending'});assert.equal(canEnterTrip(await f.flow.pay('OMO_0008')),false);
  assert.ok(f.calls.some(c=>c.path.includes('?sync=1')));
});
test('cashier cancel/weak network still queries server and recognizes actual success',async()=>{
  const f=fixture({cashierError:true});assert.equal(canEnterTrip(await f.flow.pay('OMO_0008')),true);
});
test('restart recovers through authenticated server state without invoking cashier again',async()=>{
  const f=fixture({existing:{paymentId:'p',ugvID:'OMO_0008',status:'success'}});assert.equal(canEnterTrip(await f.flow.recover()),true);assert.equal(f.counts.cashier,0);
});
test('existing other-vehicle payment blocks new collection',async()=>{
  const f=fixture({existing:{paymentId:'p',ugvID:'OTHER',status:'pending'}});await assert.rejects(f.flow.pay('OMO_0008'),/其他车辆/);assert.equal(f.counts.cashier,0);
});
test('refund requested does not display money returned, errors are explicit',()=>{
  assert.match(paymentStatusText({refundStatus:'requested'}),/处理中/);assert.match(paymentStatusText({refundStatus:'failed'}),/异常/);assert.match(paymentStatusText({refundStatus:'success'}),/成功/);
});
