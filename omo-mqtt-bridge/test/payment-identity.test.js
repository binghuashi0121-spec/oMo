const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),crypto=require('node:crypto'),path=require('node:path');
const {createPaymentIdentityVerifier}=require('../paymentIdentity');
function fixture() {
  const time=Date.now(),key=crypto.randomBytes(32).toString('base64'),envId='omo-platform-staging-d5a30d0fd8f',appid='wx6443442c17eb3220';
  const env={PAYMENT_IDENTITY_HMAC_KEY:key,PAYMENT_ENV_ID:envId,PAYMENT_APP_ID:appid};
  const context={namespace:envId,environment:JSON.stringify({WX_APPID:appid,WX_OPENID:'real_openid_123'})};
  const sandbox={exports:{},Buffer,Date:{now:()=>time},process:{env},require:name=>name==='@cloudbase/node-sdk'?require('../node_modules/@cloudbase/node-sdk'):require(name)};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../../omo-mini-program/cloudfunctions/paymentIdentity/index.js'),'utf8'),sandbox);
  const config={TCB_ENV:envId,WECHAT_APP_ID:appid,PAYMENT_IDENTITY_HMAC_KEY:key};
  return {issue:event=>sandbox.exports.main(event,context),context,env,config,time,verifier:createPaymentIdentityVerifier(config,()=>time)};
}
test('real cloud function signing binds only runtime identity, ignores supplied user and amount',async()=>{
  const f=fixture(),response=await f.issue({openid:'spoof',amountFen:1});
  assert.equal(response.code,0);assert.equal(f.verifier.verify(response.data.token).openid,'real_openid_123');
  assert.equal(f.verifier.verify(response.data.token+'tampered'),null);
});
test('payment token is bound to app/environment and expires after five minutes',async()=>{
  const f=fixture(),{data}=await f.issue();
  assert.equal(createPaymentIdentityVerifier({...f.config,TCB_ENV:'another-env'},()=>f.time).verify(data.token),null);
  assert.equal(createPaymentIdentityVerifier({...f.config,WECHAT_APP_ID:'another-app'},()=>f.time).verify(data.token),null);
  assert.equal(createPaymentIdentityVerifier(f.config,()=>f.time+301000).verify(data.token),null);
  assert.equal(createPaymentIdentityVerifier({...f.config,PAYMENT_IDENTITY_HMAC_KEY:crypto.randomBytes(32).toString('base64')},()=>f.time).verify(data.token),null);
});
test('cloud function fails closed on deployment mismatch; verifier has no default key',async()=>{
  const f=fixture();f.context.environment=JSON.stringify({WX_APPID:'other',WX_OPENID:'real_openid_123'});assert.equal((await f.issue()).code,'PAYMENT_IDENTITY_UNAVAILABLE');
  assert.equal(createPaymentIdentityVerifier({}).enabled,false);assert.throws(()=>createPaymentIdentityVerifier({PAYMENT_IDENTITY_HMAC_KEY:'bad'}));
});

test('non-miniapp invocation cannot reuse an earlier invocation identity',async()=>{
  const f=fixture();assert.equal((await f.issue()).code,0);
  f.context.environment=JSON.stringify({});assert.equal((await f.issue()).code,'PAYMENT_IDENTITY_UNAVAILABLE');
});
