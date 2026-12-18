'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { serve } = require('../server');
const { samples } = require('./helpers');
const { VEHICLE } = require('../simulation');

async function start(t) {
  let wall = 0, seq = 0;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'omo-desktop-'));
  const server = await serve({base:0,directory:dir,clock:{now:()=>wall}});
  t.after(async()=>{await server.close(); fs.rmSync(dir,{recursive:true,force:true});});
  async function request(role, endpoint, data, key=role, origin) {
    const headers={'content-type':'application/json','x-omo-local':server.keys[key]||''};
    if(origin) headers.origin=origin;
    const response=await fetch(server.urls[role]+endpoint, {
      method:data===undefined?'GET':'POST',headers,body:JSON.stringify(data)
    });
    const value=await response.json();
    if(!response.ok)throw Object.assign(new Error(value.message),{status:response.status});
    return value;
  }
  const read=role=>request(role,'/sim/state');
  const admin=async endpoint=>(await request('admin','/api/admin/v1'+endpoint)).data;
  const act=async(role,type,args)=>{
    const state=await read(role);
    args ??= type === 'end' ? {totalCents:state.order.fee.total,meters:state.order.meters} : {};
    return request(role,'/sim/action',{id:'session_'+(++seq),type,args,run:state.run,order:state.order?.id??null,rev:state.rev});
  };
  return {server,dir,request,read,admin,act,wait:ms=>{wall+=ms;}};
}
test('loopback only, deny cross-role, host, origin, unknown paths and stale reset',async t=>{
  const {request,read,server,act,dir}=await start(t);
  const state=await read('console');
  for (const url of Object.values(server.urls)) assert.match(url,/^http:\/\/127\.0\.0\.1:\d+$/);
  await assert.rejects(request('console','/sim/state',undefined,'none'),{status:403});
  await assert.rejects(request('admin','/sim/state',undefined,'console'),{status:403});
  await assert.rejects(request('console','/sim/state',undefined,'console','https://invalid.test'),{status:403});
  const status = await new Promise((resolve,reject)=>{
    http.get(server.urls.console+'/sim/state',{headers:{host:'other.local','x-omo-local':server.keys.console}},
      res=>{res.resume();resolve(res.statusCode);}).on('error',reject);
  });
  assert.equal(status,403);
  for (const role of ['rider','admin','console']) for(const endpoint of ['/payment/create','/sendCommand','/mqtt/health','/api/admin/v1/finance/adjust','/api/admin/v1/auth/login']) {
    await assert.rejects(request(role,endpoint,{}),{status:404});
  }
  await assert.rejects(act('admin','drive'),{status:404});
  await assert.rejects(act('console','reserve',{vehicle:VEHICLE}),{status:403});
  await assert.rejects(act('rider','drive'),{status:403});
  await assert.rejects(request('console','/sim/reset',{run:state.run,rev:0,site:'lake',confirm:'wrong'}));
  await assert.rejects(request('console','/sim/replay',{run:'../invalid'}));
  const taken=await act('rider','reserve',{vehicle:VEHICLE});
  const reset={run:state.run,rev:taken.rev,site:'tianma',confirm:'RESET_LOCAL'};
  await assert.rejects(request('rider','/sim/reset',reset),{status:404});
  const next=await request('console','/sim/reset',reset);
  assert.notEqual(next.run,state.run);assert.equal(next.order,null);
  assert.equal((await read('rider')).siteKey,'tianma');
  await assert.rejects(request('console','/sim/reset',reset),{status:409});
  const file=fs.readFileSync(path.join(dir,state.run+'.json'),'utf8');
  for(const key of Object.values(server.keys))assert.equal(file.includes(key),false);
  assert.equal((await request('console','/sim/replay',{run:state.run})).matches,true);
  assert.equal((await read('admin')).order,null);
});

test('clock speed affects simulation only; paused actions and delayed telemetry',async t=>{
  const {read,wait,act}=await start(t);
  await act('rider','reserve',{vehicle:VEHICLE});await act('rider','start');
  await act('console','profile',{mode:'instant'});await act('console','drive');
  wait(20000);assert.equal((await read('admin')).order.meters,0);
  await act('console','clock',{paused:false,rate:10});
  wait(10000);
  const running=await read('rider');
  assert.equal(running.elapsed,100000);
  assert.equal(running.order.meters,333.333333);
  await act('console','clock',{paused:true,rate:10});
  const parked=await act('rider','park');
  wait(50000);
  assert.equal((await read('admin')).now,parked.now);
  await act('console','step',{ms:300000});
  await act('rider','resume');
  assert.equal((await read('admin')).order.fee.parking,0);
});
test('return crossing a running-clock billing boundary requires a fresh quote even with an unchanged revision',async t=>{
  const {read,wait,act,request,admin}=await start(t);
  await act('rider','reserve',{vehicle:VEHICLE});await act('rider','start');
  await act('console','clock',{paused:false,rate:60});
  wait(1000);
  const s=await read('rider');
  assert.equal(s.order.fee.total,1050);
  const msg={id:'return_boundary',run:s.run,rev:s.rev,order:s.order.id,type:'end',
    args:{totalCents:s.order.fee.total,meters:s.order.meters}};
  wait(2);
  const send=body=>request('rider','/sim/action',body);
  await assert.rejects(send(msg),{status:409,message:/重新确认/});
  await assert.rejects(send({...msg,args:{}}),{status:400});
  await assert.rejects(send({...msg,args:{totalCents:1100,meters:1}}),{status:409});
  const pending=await read('admin');
  assert.equal(pending.rev,s.rev);
  assert.equal(pending.occupied,true);
  assert.equal(pending.order.settlement,null);
  assert.equal(pending.order.fee.total,1100);
  assert.equal((await admin('/finance/settlements')).total,0);
  const receipt=await act('rider','end');
  assert.equal(receipt.order.settlement.total,1100);
  assert.equal(receipt.order.settlement.paid,0);
  assert.equal((await admin('/finance/settlements')).total,1);
});

for (const x of samples) test('read-only admin orders/finance and mini-program share run '+x.name,async t=>{
  const {admin,read,request,act}=await start(t);
  const step=sec=>act('console','step',{ms:sec*1000});
  const state=await act('rider','reserve',{vehicle:VEHICLE});
  const id=state.order.id;
  assert.equal((await admin('/orders')).items[0].status,'waiting_pickup');
  assert.equal((await admin('/map/vehicles'))[0].activeOrderId,id);
  await act('rider','start');
  await act('console','profile',{mode:'instant'});
  for(const [i,sec] of x.drives.entries()) {
    await act('console','drive');await step(sec);
    if(x.stops[i]){
      await act('rider','park');await step(x.stops[i]);
      assert.equal((await admin('/orders/'+id)).tripProgress.isTempParking,true);
      await act('rider','resume');if(x.wait)await step(x.wait);
    }
  }
  await act('console','stop');
  const receipt=(await act('rider','end')).order.settlement;
  const order=await admin('/orders/'+id);
  assert.equal(order.status,'completed');
  assert.equal((await admin('/orders?keyword='+id)).total,1);
  assert.equal((await admin('/orders?dataCategory=business')).total,0);
  assert.equal((await admin('/finance/summary')).effectiveAmountCents,0);
  const settlements=await admin('/finance/settlements');
  assert.equal(settlements.total,1);
  const bill=await admin('/finance/settlements/'+receipt.id);
  assert.equal(bill.orderNo,id);
  assert.deepEqual([bill.fare.timeCents,bill.fare.distanceCents,bill.fare.parkingCents,bill.effectiveAmountCents],x.fare);
  assert.equal(bill.simulationPaidCents,0);
  assert.equal((await admin('/map/vehicles'))[0].activeOrderId,undefined);
  assert.equal((await read('console')).order.id,id);
  assert.equal((await request('console','/sim/replay',{run:state.run})).matches,true);
});
