const test=require('node:test');const assert=require('node:assert/strict');
const {registerStagingTripRoutes}=require('../stagingTripRouter');
const {STAGING_ENV,SIM_ID}=require('../stagingSimulation');
test('simulation overlay leaves other mutations untouched and never falls through on lookup failure',async()=>{
 const prior=process.env.TCB_ENV;process.env.TCB_ENV=STAGING_ENV;
 try {
  let invoke=0,pass=0,fail=false;const routes={};
  const db={collection:()=>({doc:id=>({get:async()=>{if(fail)throw Error('offline');return {data:{_id:id,simulation:id==='sim',ugvID:id==='sim'?SIM_ID:'OMO_0008'}};}})})};
  registerStagingTripRoutes({post:(p,h)=>routes[p]=h},{db},app=>{app.post('/trip/start',()=>invoke++);app.post('/trip/unlock',()=>invoke++);});
  const req={body:{tripId:'real'},headers:{'x-wx-env':STAGING_ENV,'x-wx-source':'wx_client','x-wx-openid':'test_user_123'}};
  let status;const res={status:s=>{status=s;return res;},json:()=>{}};const next=()=>pass++;
  await routes['/trip/start'](req,res,next);assert.equal(pass,1);assert.equal(invoke,0);
  req.body.tripId='sim';await routes['/trip/start'](req,res,next);assert.equal(invoke,1);
  req.body={ugvID:SIM_ID};await routes['/trip/unlock'](req,res,next);assert.equal(invoke,2);
  req.body={tripId:'sim'};fail=true;await routes['/trip/start'](req,res,next);assert.equal(status,503);assert.equal(pass,1);
  process.env.TCB_ENV='production';await routes['/trip/start'](req,res,next);assert.equal(pass,2);
 }finally{process.env.TCB_ENV=prior;}
});
