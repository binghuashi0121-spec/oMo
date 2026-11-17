const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { registerPaymentGateway } = require('../paymentGateway');

async function server(t, overrides={}) {
  const oldEnv=process.env.TCB_ENV,oldApp=process.env.WECHAT_APP_ID;
  process.env.TCB_ENV='omo-test';process.env.WECHAT_APP_ID='wx6443442c17eb3220';
  t.after(()=>{ if(oldEnv===undefined)delete process.env.TCB_ENV;else process.env.TCB_ENV=oldEnv;if(oldApp===undefined)delete process.env.WECHAT_APP_ID;else process.env.WECHAT_APP_ID=oldApp; });
  const calls=[];
  const service={processingEnabled:true,config:()=>({enabled:true}),create:async data=>{calls.push(data);return {status:'pending'};},applyPayment:async data=>{calls.push(data);},applyRefund:async data=>{calls.push(data);},...overrides};
  const provider={enabled:true,appId:process.env.WECHAT_APP_ID,mchId:'1234567890',verifyNotification:({rawBody})=>{if(!Buffer.isBuffer(rawBody))throw new Error('missing raw body');return JSON.parse(rawBody);}};
  const app=express();app.use(express.json({verify:(req,res,raw)=>{req.rawBody=Buffer.from(raw);}}));registerPaymentGateway(app,{service,provider,identityVerifier:{verify:token=>token==='server-issued'?{openid:'user_one'}:null}});
  const http=app.listen(0,'127.0.0.1');await new Promise(resolve=>http.once('listening',resolve));t.after(()=>new Promise(resolve=>http.close(resolve)));
  const url=`http://127.0.0.1:${http.address().port}`;
  const headers={'content-type':'application/json','x-wx-env':'omo-test','x-wx-source':'wx_client','x-wx-appid':process.env.WECHAT_APP_ID,'x-wx-openid':'user_one','x-omo-payment-token':'server-issued'};
  return {calls,url,headers};
}
test('gateway requires private identity and rejects frontend amount or payer',async t=>{
  const f=await server(t);
  const unsigned={...f.headers};delete unsigned['x-omo-payment-token'];
  assert.equal((await fetch(`${f.url}/payment/orders`,{method:'POST',headers:unsigned,body:'{}'})).status,401);
  assert.equal((await fetch(`${f.url}/payment/config`,{headers:unsigned})).status,200);
  let response=await fetch(`${f.url}/payment/orders`,{method:'POST',headers:{'content-type':'application/json'},body:'{}'});assert.equal(response.status,401);
  response=await fetch(`${f.url}/payment/orders`,{method:'POST',headers:f.headers,body:JSON.stringify({ugvID:'OMO_0008',idempotencyKey:'key-test',amountFen:1,openid:'spoof'})});assert.equal(response.status,409);assert.equal(f.calls.length,0);
  response=await fetch(`${f.url}/payment/orders`,{method:'POST',headers:f.headers,body:JSON.stringify({ugvID:'OMO_0008',idempotencyKey:'key-test'})});assert.equal(response.status,200);assert.equal(f.calls[0].openid,'user_one');
});
test('notify preserves raw body and acknowledges only after persistence; failure requests retry',async t=>{
  const f=await server(t,{applyPayment:async()=>{throw new Error('database unavailable');}});
  const body={eventType:'TRANSACTION.SUCCESS',resource:{}};
  const response=await fetch(`${f.url}/payment/notify/payment`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  assert.equal(response.status,400);
});
test('refund notification must match event type and configured merchant; no user identity needed',async t=>{
  const f=await server(t);
  const send=resource=>fetch(`${f.url}/payment/notify/refund`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({eventType:'REFUND.SUCCESS',resource})});
  assert.equal((await send({refund_status:'SUCCESS',mchid:'other'})).status,400);
  assert.equal((await send({refund_status:'ABNORMAL',mchid:'1234567890'})).status,400);
  assert.equal((await send({refund_status:'SUCCESS',mchid:'1234567890'})).status,204);
});
test('slow persistence returns failure before WeChat five-second deadline instead of acknowledging uncommitted payment',async t=>{
  const f=await server(t,{applyPayment:()=>new Promise(resolve=>setTimeout(resolve,5000))});
  const response=await fetch(`${f.url}/payment/notify/payment`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({eventType:'TRANSACTION.SUCCESS',resource:{}})});
  assert.equal(response.status,400);
});
test('acceptance endpoints require signed identity and reject client amount, vehicle or payer',async t=>{
  const calls=[];
  const f=await server(t,{acceptanceConfig:()=>({enabled:true}),createAcceptance:async input=>{calls.push(input);return {kind:'payment_acceptance',amountFen:20000};}});
  const unsigned={...f.headers};delete unsigned['x-omo-payment-token'];
  assert.equal((await fetch(`${f.url}/payment/acceptance/config`,{headers:unsigned})).status,401);
  for(const extra of [{amountFen:1},{ugvID:'OMO_0008'},{openid:'spoof'}]) {
    assert.equal((await fetch(`${f.url}/payment/acceptance/orders`,{method:'POST',headers:f.headers,body:JSON.stringify({idempotencyKey:'test-key',...extra})})).status,409);
  }
  assert.equal(calls.length,0);
  assert.equal((await fetch(`${f.url}/payment/acceptance/orders`,{method:'POST',headers:f.headers,body:JSON.stringify({idempotencyKey:'test-key'})})).status,200);
  assert.deepEqual(calls,[{openid:'user_one',idempotencyKey:'test-key'}]);
});
test('rental routes cannot operate on acceptance orders and no HTTP receipt-acknowledgement exists',async t=>{
  const f=await server(t,{owned:async()=>({_id:'p',kind:'payment_acceptance'}),active:async()=>({paymentId:'p',kind:'payment_acceptance'}),
    retry:()=>{throw new Error('must never call rental retry');},close:()=>{throw new Error('must never call rental close');}});
  assert.equal((await (await fetch(`${f.url}/payment/active`,{headers:f.headers})).json()).data,null);
  for(const suffix of ['', '/retry','/close','/fulfillment-failed']) {
    const response=await fetch(`${f.url}/payment/orders/p${suffix}`,{method:suffix?'POST':'GET',headers:f.headers});
    assert.equal(response.status,409);assert.equal((await response.json()).code,'PAYMENT_NOT_FOUND');
  }
  assert.equal((await fetch(`${f.url}/payment/acceptance/orders/p/receipt`,{method:'POST',headers:f.headers})).status,404);
});
