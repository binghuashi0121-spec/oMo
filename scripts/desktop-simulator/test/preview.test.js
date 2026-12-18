'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const vm=require('node:vm');
const os=require('node:os');
const fs=require('node:fs');
const {serve}=require('../server');
const {prepareMini,APPID}=require('../prepare-mini');
const {stop,listenForStop,running}=require('../stop');
const {openDesktop}=require('../open');
const {DATA}=require('../room');
const {VEHICLE,replay,MAX_CONTINUOUS_MS,MAX_ACTIONS}=require('../simulation');

async function setup(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'omo-sim-'));
  let wall=0;
  const server=await serve({directory:path.join(root,'records'),base:0,clock:{now:()=>wall}});
  const project=prepareMini(server,root);
  t.after(async()=>{await server.close();fs.rmSync(root,{recursive:true,force:true});});
  return {root,project,server,wait:ms=>{wall+=ms;},read:f=>fs.readFileSync(path.join(project,f),'utf8')};
}
test('preview includes each page registration, new AppID, local assets and only rider access',async t=>{
  const {root,server,project,read}=await setup(t);
  const app=JSON.parse(read('app.json'));
  const config=JSON.parse(read('project.config.json'));
  assert.equal(config.appid,APPID);assert.equal(config.appid,'wx5a2a75a6b09155e7');
  assert.deepEqual(app.pages,['pages/ride/index']);
  for(const name of app.pages){
    for(const ext of ['wxml','wxss','js','json'])assert.ok(read(name+'.'+ext).length);
    assert.deepEqual(JSON.parse(read(name+'.json')).usingComponents,{});
  }
  const files=fs.readdirSync(project,{recursive:true}).filter(f=>fs.statSync(path.join(project,f)).isFile());
  assert.equal(files.length,12);
  const bundle=files.filter(f=>!f.endsWith('.png')).map(read).join('\n');
  assert.equal(bundle.includes(server.keys.rider),true);
  assert.equal(bundle.includes(server.keys.console)||bundle.includes(server.keys.admin),false);
  assert.doesNotMatch(bundle,/wx\.(?:cloud|login|requestPayment)|https:\/\/|mqtt:\/\/|cloudbase|wx\.getLocation/i);
  assert.equal(fs.statSync(path.join(project,'local.js')).mode&0o077,0);
  assert.equal(read('tripPricing.js'),fs.readFileSync(path.resolve(__dirname,'../../../omo-mini-program/utils/tripPricing.js'),'utf8'));
  for(const url of ['https://invalid.test','http://localhost:9000','http://127.0.0.1:1/path','http://127.0.0.1:5?bad=1']) {
    assert.throws(()=>prepareMini({...server,urls:{rider:url}},root));
  }
});

async function riderPage(t,options={}) {
  const {project,read,server}=await setup(t);
  const requests=[];
  let page;
  const wx={
    getAccountInfoSync:()=>({miniProgram:{envVersion:options.env||'develop',appId:options.app||APPID}}),
    getDeviceInfo:()=>({platform:options.platform||'devtools'}),
    scanCode:options.scanCode,
    request:async req=>{
      requests.push({method:req.method,id:req.data?.id});
      assert.equal(req.url.startsWith(server.urls.rider+'/sim/'),true);
      const response=await fetch(req.url,{headers:req.header,method:req.method,body:req.method==='POST'?JSON.stringify(req.data):undefined});
      const result={statusCode:response.status,data:await response.json()};
      if(req.method==='POST'&&options.drop){
        options.drop=false;req.fail();return;
      }
      req.success(result);
    }
  };
  const filename=path.join(project,'pages/ride/index.js');
  vm.runInNewContext(read('pages/ride/index.js'),{wx,Page:spec=>{page=spec;},
    require:require('node:module').createRequire(filename),clearInterval,setInterval},{filename});
  page.setData=(value,next)=>{Object.assign(page.data,value);next?.();};
  page.onLoad();await page.refresh();
  t.after(()=>page.onUnload());
  return {page,requests,server};
}

test('physical platform, wrong AppID and non-develop preview never send a request',async t=>{
  for(const options of [{app:'other'},{platform:'ios'},{platform:'android'},{env:'release'},{env:'trial'}]){
    const {page,requests}=await riderPage(t,options);
    assert.ok(!page.allowed);assert.match(page.data.error,/开发者工具/);
    page.fill();await page.reserve();page.scan();
    assert.equal(requests.length,0);
  }
});
test('only the exact local QR may reserve, and a delayed scan cannot cross a scene reset',async t=>{
  const scans=[];
  const {page,requests,server}=await riderPage(t,{scanCode:req=>scans.push(req)});
  page.scan();page.scan();
  assert.equal(scans.length,1);
  assert.equal(scans[0].onlyFromCamera,true);
  scans[0].success({result:'OTHER_VEHICLE'});
  assert.equal(page.data.typed,'');
  assert.equal(server.room.sim.orders.length,0);
  page.scan();
  const scene=server.room.sim;
  server.room.reset({run:scene.seed.run,rev:scene.rev,site:'tianma',confirm:'RESET_LOCAL'});
  await page.refresh();
  await scans[1].success({result:VEHICLE});
  assert.match(page.data.error,/扫码期间演练已更新/);
  assert.equal(requests.filter(r=>r.method==='POST').length,0);
  assert.equal(server.room.sim.orders.length,0);
  page.scan();
  await scans[2].success({result:VEHICLE});
  assert.equal(page.data.phase,'waiting');
  assert.equal(page.data.scene,server.room.sim.seed.run);
  assert.equal(server.room.sim.orders.length,1);
});
test('invalid vehicle never reserves; loss of a response reuses the operation id; reset never transfers user intent',async t=>{
  const {page,requests,server}=await riderPage(t,{drop:true});
  assert.equal(page.data.ready,true);
  page.typeCode({detail:{value:'OMO_0008'}});await page.reserve();
  assert.equal(server.room.sim.orders.length,0);
  page.fill();await page.reserve();
  assert.equal(page.data.phase,'waiting');
  const ids=requests.filter(r=>r.method==='POST').map(r=>r.id);
  assert.equal(ids.length,2);assert.equal(ids[0],ids[1]);
  assert.equal(server.room.sim.orders.length,1);
  await page.start();assert.equal(page.data.phase,'active');
  const s=server.room.sim;
  server.room.reset({run:s.seed.run,rev:s.rev,site:'tianma',confirm:'RESET_LOCAL'});
  await page.toggleParking();
  assert.equal(server.room.sim.orders.length,0);
  assert.equal(server.room.sim.history.length,0);
  assert.match(page.data.error,/订单状态已更新/);
});
test('simulated sleep pauses the clock; valid prior snapshots survive close and can be replayed',async t=>{
  const {server,wait,root}=await setup(t);
  const sim=server.room.sim;
  const send=(role,type,args={})=>sim.action(role,{run:sim.seed.run,rev:sim.rev,id:'operation_'+sim.rev,
    type,args,order:sim.trip?.id??null});
  send('rider','reserve',{vehicle:VEHICLE});send('rider','start');send('console','drive');
  send('console','clock',{paused:false,rate:60});
  wait(1000);server.room.sync();
  const value=sim.snapshot().order;
  wait(360000);server.room.sync();
  assert.ok(sim.paused);assert.deepEqual(sim.snapshot().order,value);
  await server.close();
  const file=path.join(root,'records',sim.seed.run+'.json');
  assert.equal(fs.statSync(file).mode&0o077,0);
  assert.equal(replay(JSON.parse(fs.readFileSync(file,'utf8'))).matches,true);
});
test('late 60× ticks stop exactly at the 24-hour replay boundary and a manual resume keeps the same order',async t=>{
  const {server,wait}=await setup(t);
  const {room}=server,s=room.sim;
  const send=(role,type,args={})=>s.action(role,{run:s.seed.run,rev:s.rev,id:'longrun_'+s.rev,
    type,args,order:s.trip?.id??null});
  send('rider','reserve',{vehicle:VEHICLE});send('rider','start');send('console','drive');
  const id=s.trip.id;
  send('console','clock',{paused:false,rate:60});
  for(let i=0;i<50&&!s.paused;i++){wait(29999);room.sync();}
  assert.equal(s.now-s.seed.epoch,MAX_CONTINUOUS_MS);
  assert.ok(s.paused && s.vehicle.stopped && s.battery<=10);
  assert.equal(s.trip.settlement,null);
  assert.equal(s.orders.length,1);
  assert.ok(replay(s.archive()).matches);
  send('console','clock',{paused:false,rate:1});
  wait(3000);room.sync();
  assert.equal(s.now-s.seed.epoch,MAX_CONTINUOUS_MS+3000);
  assert.equal(s.active.id,id);
  assert.equal(s.snapshot().order.fee.paid,0);
  assert.ok(replay(s.archive()).matches);
});
test('an exhausted command budget still permits the protective clock pause and a clean reset',async t=>{
  const {server,wait}=await setup(t);
  const {room}=server,s=room.sim;
  const clock=()=>s.action('console',{run:s.seed.run,rev:s.rev,id:'clock_limit_'+s.rev,order:null,
    type:'clock',args:{paused:false,rate:60}});
  for(let i=0;i<MAX_ACTIONS;i++)clock();
  wait(50);room.sync();
  assert.ok(s.paused);
  assert.equal(s.history.length,MAX_ACTIONS+1);
  assert.throws(clock,/操作上限/);
  room.reset({run:s.seed.run,rev:s.rev,site:'lake',confirm:'RESET_LOCAL'});
  assert.ok(room.check({run:s.seed.run}).matches);
  assert.ok(room.sim.paused && room.sim.history.length===0);
});
test('local stop channel shuts down only its own simulator and is not accessible over HTTP',async t=>{
  const {server,root}=await setup(t);
  const pathName=path.join(root,'stop.sock');
  assert.equal(await running(pathName),false);
  const socket=await listenForStop(async()=>{socket.close();await server.close();return true;},pathName);
  t.after(()=>{if(socket.listening)socket.close();});
  assert.equal(fs.statSync(pathName).mode&0o777,0o600);
  assert.equal(await running(pathName),true);
  assert.ok(socket.listening);
  for(const role of ['console','admin','rider']){
    const res=await fetch(server.urls[role]+'/sim/stop',{headers:{'x-omo-local':server.keys[role],'Content-Type':'application/json'},method:'POST',body:'{}'});
    assert.equal(res.status,404);
  }
  await stop(pathName);
  assert.equal(fs.existsSync(pathName),false);
  assert.equal(await running(pathName),false);
});

test('open targets only Microsoft Edge and the daily development preview, with no fallback browser',async()=>{
  const calls=[];
  const run=async (file,args)=>calls.push([file,args]);
  assert.deepEqual(await openDesktop(run,'darwin'),[]);
  assert.deepEqual(calls,[
    ['/usr/bin/open',['-b','com.microsoft.edgemac','http://127.0.0.1:64561/','http://127.0.0.1:64562/']],
    ['/Applications/wechatwebdevtools.app/Contents/MacOS/cli',['open','--project',path.join(DATA,'wechat-preview')]]
  ]);
  await openDesktop(run,'linux');
  assert.equal(calls.length,2);
  const failed=[];
  const warnings=await openDesktop(async file=>{ failed.push(file);throw Error('private detail'); },'darwin');
  assert.equal(failed.length,2);
  assert.equal(warnings.length,2);
  assert.doesNotMatch(warnings.join(' '),/private detail/);
});
