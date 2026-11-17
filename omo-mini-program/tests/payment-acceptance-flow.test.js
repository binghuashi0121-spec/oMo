const test=require('node:test');
const assert=require('node:assert/strict');
const {createAcceptanceFlow}=require('../utils/paymentAcceptanceFlow');
function fixture() {
  let current=null,key='',cashiers=0,creates=0,sequence=0,enabled=true,failCashier=false,loseCreate=false;
  const calls=[];
  const dependencies={loadKey:()=>key,saveKey:v=>{key=v;},makeKey:()=>`key-${++sequence}-test`,
    requestPayment:async()=>{cashiers++;if(failCashier)throw new Error('weak network/cancel');},
    callBridge:async req=>{
      calls.push(req);assert.ok(req.path.startsWith('/payment/acceptance/'));
      let data;
      if(req.path.endsWith('/config'))data={enabled,amountFen:20000};
      else if(req.path.endsWith('/active'))data=current;
      else if(req.path.endsWith('/orders')){creates++;current={paymentId:req.data.idempotencyKey,kind:'payment_acceptance',amountFen:20000,status:'pending',clientPayment:{package:'test'}};if(loseCreate){loseCreate=false;throw new Error('lost response');}data=current;}
      else if(req.path.endsWith('?sync=1'))data=current={...current,status:'success',refundStatus:'processing',clientPayment:null};
      else if(req.path.endsWith('/close'))data=current={...current,status:'closed'};
      else if(req.path.endsWith('/retry'))data=current={...current,clientPayment:{package:'test'}};
      return {code:0,data};
    }};
  return {createFlow:()=>createAcceptanceFlow(dependencies),calls,current:()=>current,set:v=>{current=v;},disable:()=>{enabled=false;},
    lose:()=>{loseCreate=true;},cancel:()=>{failCashier=true;},stats:()=>({cashiers,creates,key})};
}
test('acceptance double clicks pay once, fixed payload has no identity amount or vehicle',async()=>{
  const f=fixture(),flow=f.createFlow();await Promise.all([flow.pay(),flow.pay()]);
  assert.equal(f.stats().cashiers,1);assert.equal(f.stats().creates,1);
  assert.deepEqual(f.calls.find(r=>r.method==='POST').data,{idempotencyKey:'key-1-test'});
});
test('lost create response and process restart recover server order without creating another payment',async()=>{
  const f=fixture();f.lose();await assert.rejects(f.createFlow().pay());
  await f.createFlow().pay();assert.equal(f.stats().creates,1);assert.equal(f.stats().cashiers,1);
});
test('cashier cancel or weak network still queries authoritative server state',async()=>{
  const f=fixture();f.cancel();assert.equal((await f.createFlow().pay()).refundStatus,'processing');
  assert.ok(f.calls.some(r=>r.path.endsWith('?sync=1')));
});
test('recovery never calls cashier and works after new acceptance disabled',async()=>{
  const f=fixture();await f.createFlow().pay();f.disable();const flow=f.createFlow();
  assert.equal((await flow.recover()).status,'success');assert.equal(f.stats().cashiers,1);await assert.rejects(flow.pay(),/未获准/);
});
test('success cannot start another order until receipt; receipt chooses a fresh durable key',async()=>{
  const f=fixture(),flow=f.createFlow();await flow.pay();await flow.pay();assert.equal(f.stats().cashiers,1);
  const prior={...f.current(),receiptConfirmedAt:'2026-10-20T00:00:00Z'};f.set(prior);flow.markReceipt(prior);
  await flow.pay();assert.equal(f.stats().creates,2);assert.equal(f.stats().key,'key-2-test');
});
test('closed acceptance is not silently replaced by another charge',async()=>{
  const f=fixture();f.set({paymentId:'closed',status:'closed'});await assert.rejects(f.createFlow().pay(),/已关闭/);assert.equal(f.stats().cashiers,0);
});
test('amount changes after the user confirmation cannot open a cashier',async()=>{
  const f=fixture();await assert.rejects(f.createFlow().pay(100),/金额已变化/);
  assert.equal(f.stats().creates,0);assert.equal(f.stats().cashiers,0);
  f.set({paymentId:'old-order',amountFen:100,status:'pending'});
  await assert.rejects(f.createFlow().pay(20000),/金额与本次验收配置不一致/);
  assert.equal(f.stats().cashiers,0);
});
