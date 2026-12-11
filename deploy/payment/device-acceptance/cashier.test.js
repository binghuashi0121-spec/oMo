'use strict';
const assert = require('node:assert/strict');
const {test} = require('node:test');
const {createHash} = require('node:crypto');
const {APP, ENV, ORDERS, REFUNDS, ids, key, createCashier} = require('./cashier');
const {notification} = require('./notifications');
const {operate} = require('./operator');
const {createHandler} = require('./handler');

const merchant='9000097396', openid='test_payer_for_new_app', uid=key(JSON.stringify([APP,openid]));
const token='session_'+'a'.repeat(64), context={APPID:APP,ENV,OPENID:openid};
const ref=ids(merchant,'pay'), first=ids(merchant,'cancel');
const txnId='4200000000000000000123456789', refundId='5030000000000000000123456789';
const now=Date.now();

function fixture() {
  const rows=new Map(), remote=new Map(), calls=[], clock=()=>now;
  const snapshot=map=>({
    async get(n,k){return structuredClone(map.get(n+'/'+k));},
    async set(n,k,v){map.set(n+'/'+k,structuredClone(v));},
    async update(n,k,v){assert(map.has(n+'/'+k));map.set(n+'/'+k,{...map.get(n+'/'+k),...structuredClone(v)});}
  });
  const store={...snapshot(rows),async transaction(f){
    const copy=structuredClone(rows), result=await f(snapshot(copy));rows.clear();
    for(const [k,v] of copy) rows.set(k,v);return result;
  }};
  rows.set('Session/'+uid,{userId:uid,openid,appId:APP,tokenHash:createHash('sha256').update(token).digest('hex'),
    expireTime:new Date(now+86400000),authSource:'wechat_phone'});
  rows.set('User/'+uid,{appId:APP,openid,status:'active'});
  const env={DEVICE_CASHIER_ENV_ID:ENV,WECHAT_APP_ID:APP,WECHAT_PAY_MCH_ID:merchant,DEVICE_CASHIER_TESTER_ID:uid,
    DEVICE_CASHIER_CANCEL_ENABLED:'true',DEVICE_CASHIER_PAY_ENABLED:'false',DEVICE_CASHIER_EXPIRES_AT:new Date(now+86400000).toISOString()};
  const refundResource={transaction_id:txnId,out_trade_no:ref.trade,out_refund_no:ref.refundNo,refund_id:refundId,
    amount:{total:100,refund:100,payer_refund:100,currency:'CNY'}};
  let refund;
  const provider={enabled:true,appId:APP,mchId:merchant,
    async createJsapi(o){
      calls.push(['prepay',o.outTradeNo]);assert.equal(o.amountFen,100);assert.equal(o.openid,openid);
      remote.set(o.outTradeNo,{appid:APP,mchid:merchant,out_trade_no:o.outTradeNo,trade_type:'JSAPI',amount:{total:100,currency:'CNY'},payer:{openid},trade_state:'NOTPAY'});
      return {prepay_id:'prepay_1'};
    },
    buildClientPayment(id){return {package:'prepay_id='+id};},
    async queryPayment(id){calls.push(['query',id]);return structuredClone(remote.get(id));},
    async closePayment(id){calls.push(['close',id]);remote.get(id).trade_state='CLOSED';},
    verifyNotification({headers,rawBody}) {
      assert.equal(headers['wechatpay-signature'],'verified_test_fixture');
      return JSON.parse(rawBody.toString());
    },
    async requestRefund(o){
      assert.equal(o.outRefundNo,ref.refundNo);assert.equal(o.outTradeNo,ref.trade);assert.equal(o.amountFen,100);assert.equal(o.totalFen,100);
      calls.push(['refund',o.outRefundNo]);refund={...refundResource,status:'PROCESSING'};return refund;
    },
    async queryRefund(){calls.push(['rquery',ref.refundNo]);return refund;}
  };
  const dependencies={store,env,provider,clock};const service=createCashier(dependencies);
  const rpc=(action,purpose)=>service.handle(context,{action,purpose,token});
  const notify=(kind,event)=>notification({...dependencies,kind,raw:Buffer.from(JSON.stringify(event)),headers:{'wechatpay-signature':'verified_test_fixture'}});
  const payment=(purpose='pay')=>{
    const trade=ids(merchant,purpose).trade;
    return {id:'payment-event-01',eventType:'TRANSACTION.SUCCESS',resource:{...remote.get(trade),transaction_id:txnId,
      amount:{total:100,payer_total:100,currency:'CNY'},trade_state:'SUCCESS',success_time:new Date(now).toISOString()}};
  };
  const refundEvent=()=>({id:'refund-event-01',eventType:'REFUND.SUCCESS',resource:{...refundResource,mchid:merchant,refund_status:'SUCCESS'}});
  const op=action=>operate({...dependencies,action,outTradeNo:ref.trade});
  const startPaid=async()=>{
    await rpc('prepare','cancel');await rpc('close','cancel');env.DEVICE_CASHIER_PAY_ENABLED='true';await rpc('prepare','pay');
  };
  return {env,store,provider,calls,rows,remote,service,dependencies,rpc,op,notify,payment,refundEvent,startPaid};
}

test('one cancel, one charge, distinct IDs; physical status and gates control cash desk',async()=>{
  const f=fixture();
  const empty=await f.rpc('status','cancel');assert.equal(empty.status,'empty');assert(empty.prepareEnabled);
  assert.equal((await f.rpc('status','pay')).prepareEnabled,false);
  f.env.DEVICE_CASHIER_PAY_ENABLED='true';
  await assert.rejects(f.rpc('prepare','pay'),{detail:'PREPARE_DISABLED'});
  const created=await f.rpc('prepare','cancel');assert.equal(created.outTradeNo,first.trade);assert(created.clientPayment);
  assert.deepEqual((await f.rpc('prepare','cancel')).clientPayment,created.clientPayment);assert.equal(f.calls.length,1);
  assert.equal((await f.rpc('status','cancel')).clientPayment,undefined);
  assert.equal((await f.rpc('close','cancel')).status,'closed');assert.equal((await f.rpc('close','cancel')).status,'closed');
  assert.deepEqual(f.calls.map(x=>x[0]),['prepay','query','close','query']);
  f.env.DEVICE_CASHIER_PAY_ENABLED='false';await assert.rejects(f.rpc('prepare','pay'),{detail:'PREPARE_DISABLED'});
  f.env.DEVICE_CASHIER_PAY_ENABLED='true';assert.equal((await f.rpc('prepare','pay')).outTradeNo,ref.trade);
  await assert.rejects(f.rpc('close','pay'),{detail:'INVALID_CLOSE_PURPOSE'});
  assert.notEqual(first.trade,ref.trade);assert.equal(f.calls.filter(x=>x[0]==='prepay').length,2);
});

test('requires platform identity, matching current session, tester and active user',async()=>{
  const f=fixture(),e={purpose:'cancel',action:'prepare',token};for(const ctx of [{}, {...context,APPID:'old'}, {...context,ENV:'old'}]){
    await assert.rejects(f.service.handle(ctx,e),{code:401});
  }
  await assert.rejects(f.service.handle({...context,OPENID:'another_user'},e),{code:403});
  await assert.rejects(f.service.handle(context,{...e,amount:1}),{code:400});
  await assert.rejects(f.service.handle(context,{...e,token:token.replace(/a/g,'b')}),{code:401});
  f.rows.get('User/'+uid).status='disabled';await assert.rejects(f.service.handle(context,e),{code:401});assert.deepEqual(f.calls,[]);
});

test('uncertain/paid cancel cannot unlock the second slot or cause refund',async()=>{
  const f=fixture();await f.rpc('prepare','cancel');f.env.DEVICE_CASHIER_PAY_ENABLED='true';
  f.provider.closePayment=async()=>{throw Error('network');};await assert.rejects(f.rpc('close','cancel'),{detail:'CLOSE_UNCONFIRMED'});
  assert.equal((await f.rpc('status','pay')).prepareEnabled,false);
  f.remote.get(first.trade).trade_state='SUCCESS';await assert.rejects(f.rpc('close','cancel'),{detail:'ORDER_NOT_UNPAID'});
  await f.notify('payment',f.payment('cancel'));assert.equal((await f.rpc('status','cancel')).status,'success');
  await assert.rejects(f.rpc('prepare','pay'),{detail:'PREPARE_DISABLED'});assert.equal(f.rows.get(ORDERS+'/'+first.order).unexpectedPayment,true);
  assert(!f.calls.some(x=>x[0]==='refund'));
});

test('payment notification is the only positive evidence; enforce payer, merchant, transaction, amount and real event',async()=>{
  const f=fixture();await f.startPaid();const original=f.payment();
  for(const patch of [{payer:{openid:'other'}},{mchid:'other'},{appid:'old'},{amount:{total:100,payer_total:99,currency:'CNY'}},
    {amount:{total:200,payer_total:100,currency:'CNY'}},{trade_type:'NATIVE'},{transaction_id:''}, {out_trade_no:'other'}]){
    await assert.rejects(f.notify('payment',{...original,resource:{...original.resource,...patch}}));
  }
  assert.equal((await f.rpc('status','pay')).status,'pending');
  await assert.rejects(f.op('refund-after-web-confirmed'),{detail:'PAID_NOTIFICATION_REQUIRED'});
  const mapKey = 'payment_transactions/' + createHash('sha256').update(merchant + ':' + txnId).digest('hex').slice(0, 28);
  f.rows.set(mapKey, {mchId:merchant, transactionId:txnId, paymentId:'a-different-order'});
  await assert.rejects(f.notify('payment', original), {detail:'TRANSACTION_CONFLICT'});
  f.rows.delete(mapKey);
  await f.notify('payment',original);await f.notify('payment',original);
  assert.equal(f.rows.get(mapKey).paymentId, ref.order);
  assert.equal(f.rows.get(ORDERS+'/'+ref.order).payerAmountFen,100);
  assert.equal(f.rows.get(ORDERS+'/'+ref.order).paymentNotificationTransactionId,txnId);
  assert.equal([...f.rows.keys()].filter(k=>k.startsWith('payment_notify_receipts/')).length,1);
  assert.equal([...f.rows.keys()].filter(k=>k.startsWith('payment_transactions/')).length,1);
  assert(!f.rows.has(REFUNDS+'/'+ref.refund));assert(!f.calls.some(x=>x[0]==='refund'));
  await assert.rejects(f.notify('payment',{...original,resource:{...original.resource,transaction_id:txnId+'1'}}));
});

test('explicit full refund and independent evidence for WeChat status and payer receipt',async()=>{
  const f=fixture();await f.startPaid();await f.notify('payment',f.payment());
  await assert.rejects(f.notify('refund',f.refundEvent()));await assert.rejects(f.op('read-refund'));
  await assert.rejects(f.op('confirm-payer-receipt'),{detail:'REFUND_NOT_COMPLETE'});
  await f.op('refund-after-web-confirmed');await f.op('refund-after-web-confirmed');
  assert.equal(f.calls.filter(x=>x[0]==='refund').length,1);
  const query = f.provider.queryRefund;
  f.provider.queryRefund = async () => null;
  await assert.rejects(f.op('read-refund'), {detail: 'REFUND_QUERY_UNCONFIRMED'});
  assert.equal(f.calls.filter(x=>x[0]==='refund').length,1);
  f.provider.queryRefund = query;
  const success=f.refundEvent();await assert.rejects(f.notify('refund',{...success,resource:{...success.resource,transaction_id:txnId+'2'}}));
  await f.notify('refund',success);await f.notify('refund',success);
  await f.op('read-refund'); // Old signed PROCESSING response cannot revert success.
  assert.equal(f.rows.get(REFUNDS+'/'+ref.refund).status,'success');
  assert.equal(f.rows.get(REFUNDS+'/'+ref.refund).refundNotificationId,success.id);
  assert.equal(f.rows.get(ORDERS+'/'+ref.order).receiptConfirmedAt,undefined);
  assert.equal((await f.op('confirm-payer-receipt')).status,'PAYER_RECEIPT_CONFIRMED');
  assert(f.rows.get(ORDERS+'/'+ref.order).receiptConfirmedAt);
});

test('HTTP only accepts exact signed notification routes; excludes operator and mobile actions',async()=>{
  const f=fixture();await f.startPaid();const h=createHandler(()=>f.dependencies);
  const ctx=()=>{throw Error('HTTP must never request mini-program identity');};
  const evt={httpMethod:'POST',path:'/device-cashier/notify/payment',headers:{'Wechatpay-Signature':'verified_test_fixture'},
    body:Buffer.from(JSON.stringify(f.payment())).toString('base64'),isBase64Encoded:true};
  assert.equal((await h({...evt,path:'/device-cashier/refund-after-web-confirmed'},ctx)).statusCode,404);
  assert.equal((await h({...evt,path:'/prepare',action:'prepare',purpose:'pay',token},ctx)).statusCode,404);
  assert.equal((await h({...evt,httpMethod:'GET'},ctx)).statusCode,404);
  assert.equal((await h({...evt,headers:{}},ctx)).statusCode,400);
  assert.equal((await h({...evt,body:f.payment()},ctx)).statusCode,400);
  assert.equal((await h(evt,ctx)).statusCode,204);
  assert.equal((await h({...evt,path:'/payment',requestContext:{envId:ENV}},ctx)).statusCode,204);
  assert.equal((await h({...evt,path:'/payment',requestContext:{envId:'another-environment'}},ctx)).statusCode,404);
  assert.equal((await h({action:'refund-after-web-confirmed',purpose:'pay',token},()=>context)).code,400);
  assert.equal((await h({action:'status',purpose:'pay',token},()=>context)).data.notificationReceived,true);
});
