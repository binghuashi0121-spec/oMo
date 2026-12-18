import 'reflect-metadata';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { ParkModule } from '../src/park/park.module';
import { ParkService, VerifiedSession } from '../src/park/park.service';
import { SimulationFeed, initialVehicle } from '../src/park/simulation-feed';
import { EventLeases } from '../src/park/event-leases';
import { CloudSimulationStore, target, scopedKey } from '../src/park/simulation-store';

import { SessionDirectory } from '../src/park/sessions';
import { EventWorker, dueEvents, refreshView } from '../src/park/event-worker';
import { startParkServer } from '../src/park/runtime';

const car='OMO_SIM_01';
const who:VerifiedSession={...target,role:'rider',audience:'park-api',subject:'rider1',scene:'scene1',
  scenicAreaId:'park1',expiresAt:Date.now()+60000};
const admin:VerifiedSession={...who,role:'admin'};
const controller:VerifiedSession={...who,role:'console'};
const reserve=()=>({requestId:randomUUID(),revision:0,orderId:null,type:'reserve'});
function fixture(){
  const partition=scopedKey(who,'partition');
  let values=new Map<string,object>();
  const add=(table:string,id:string,value:object)=>values.set(table+'/'+id,{_id:id,schema:1,partition,simulated:true,value});
  add('park_sim_vehicles',scopedKey(who,'vehicle',car),initialVehicle(car));
  add('park_sim_clocks',scopedKey(who,'clock'),{at:0,revision:0,paused:true});
  let wall=Date.now(), fail=false;
  const now=()=>wall;
  // Shape of the project's Node SDK. A staged copy models rollback, not
  // CloudBase conflict semantics. No real database or SDK client is opened.
  type Run=ConstructorParameters<typeof CloudSimulationStore>[0]['runTransaction'];
  const db={config:{env:String(target.env),throwOnCode:true},runTransaction:async (fn:Parameters<Run>[0])=>{
    for(let retry=0;retry<4;retry++){
    const before=values;
    const draft=structuredClone(before);
    let dirty=false;
    await fn({collection(name){
      assert.match(name,/^park_sim_(orders|vehicles|receipts|events|clocks|views|sessions)$/);
      return {doc(id){
        const k=name+'/'+id;
        return {
          async get(){return {data:draft.get(k)??null};},
          async set(data){
            dirty=true;
            const existing=draft.has(k);
            draft.set(k,{...data,_id:id});
            return existing ? {updated:1}:{updated:0,upserted:[{_id:id}]};
          }
        };
      }};
    }});
    if(fail)throw Error('rollback');
    if(!dirty)return;
    if(before!==values)continue;
    values=draft;
    return;
    }
    throw Error('conflict');
  },command:{lte:(n:number)=>n},collection(name:string){
    assert.equal(name,'park_sim_events');
    return {where(filter:object){
      const f=filter as Record<string,unknown>;
      return {orderBy(field:string,direction:string){
        assert.equal(field,'value.nextAt');
        assert.equal(direction,'asc');
        return this;
      },limit(limit:number){
        assert.equal(limit,20);
        return this;
      },async get(){
        const rows=[...values.entries()].filter(([k])=>k.startsWith(name+'/')).map(([,v])=>
          v as {partition:string;value:{status:string;nextAt:number}});
        return {data:rows.filter(r=>r.partition===f.partition&&r.value.status===f['value.status']&&
          r.value.nextAt<=Number(f['value.nextAt'])).sort((a,b)=>a.value.nextAt-b.value.nextAt).slice(0,20)};
      }};
    }};
  }};
  const store=new CloudSimulationStore(db);
  const api=new ParkService(store,now);
  const feed=new SimulationFeed(store,now);
  const leases=new EventLeases(store,now);
  const update=(seq:number,orderId:string|null,link:'online'|'offline'='online',simulationTime=0,
      odometerMeters=0,stopped=true,receivedAt=now())=>
    feed.record(who,{vehicleId:car,orderId,receivedAt,seq,simulationTime,link,stopped,ready:true,
      odometerMeters:link==='online'?odometerMeters:null});
  return {api,store,db,leases,update,now,advance:(ms:number)=>wall+=ms,fail:(b:boolean)=>fail=b};
}

test('服务端入口只按独立会话派发，拒绝伪造身份、实车及越权写入',async()=>{
  const f=fixture();
  const raw=randomBytes(32).toString('base64url');
  const digest=createHash('sha256').update(raw).digest('hex');
  const mod=await Test.createTestingModule({imports:[ParkModule.register(f.store,
    async h=>h===digest?who:null)]}).compile();
  const app=mod.createNestApplication({logger:false});
  try{
    await app.listen(0,'127.0.0.1');
    const http=request(app.getHttpServer());
    const endpoint='/park/v1/vehicles/'+car;
    const auth='Bearer '+raw;
    assert.equal((await http.get(endpoint).set('X-Role','admin')).status,401);
    assert.equal((await http.get(endpoint).set('Authorization',auth)).status,200);
    assert.equal((await http.post(endpoint+'/actions').set('Authorization',auth).send({...reserve(),role:'admin'})).status,400);
    assert.equal((await http.get('/park/v1/vehicles/REAL').set('Authorization',auth)).status,400);
    await assert.rejects(async()=>f.api.execute(admin,car,reserve()),/游客/);
    await assert.rejects(async()=>f.api.state({...who,mode:'production'},car),/身份/);
    f.db.config.env='wrong';
    await assert.rejects(f.api.state(who,car),/未就绪/);
  }finally{await app.close();}
});

test('拒绝无证据取车，提交失败不占用，相同请求复用，跨用户隐藏订单',async()=>{
  const f=fixture();
  const a=reserve();
  await assert.rejects(f.api.execute(who,car,a),/不可租/);
  await f.update(1,null);
  f.fail(true);
  await assert.rejects(f.api.execute(who,car,a),/未就绪/);
  f.fail(false);
  assert.equal((await f.api.state(who,car)).occupied,false);
  const order=await f.api.execute(who,car,a);
  assert.deepEqual(await f.api.execute(who,car,a),order);
  const other={...who,subject:'rider2'};
  assert.equal((await f.api.state(other,car)).order,null);
  await assert.rejects(f.api.execute(other,car,reserve()),/占用/);
  await assert.rejects(f.api.execute(who,car,{...a,revision:1}),/请求编号/);
  const cancel={type:'cancel',orderId:order.id,revision:1,requestId:randomUUID()};
  await assert.rejects(f.api.execute(who,car,cancel),/停稳/);
  await f.update(2,order.id);
  await f.api.execute(who,car,cancel);
  assert.equal((await f.api.state(admin,car)).occupied,false);
});

test('离线受理按场景时间停费，重复推进只记一次，恢复上报不能放车',async()=>{
  const f=fixture();
  await f.update(1,null);
  const order=await f.api.execute(who,car,reserve());
  await f.update(2,order.id);
  await f.api.execute(who,car,{type:'start',orderId:order.id,revision:1,requestId:randomUUID()});
  await f.update(3,order.id,'offline');
  assert.equal(await f.update(2,order.id),'ignored');
  const step={revision:0,requestId:randomUUID(),seconds:360};
  await assert.rejects(async()=>f.api.step(who,step),/控制台/);
  await f.api.step(controller,step);
  assert.equal((await f.api.step(controller,step)).at,360000);
  const stop={type:'returnOffline',orderId:order.id,revision:2,requestId:randomUUID()};
  const original=await f.api.execute(who,car,stop);
  assert.equal(original.cutoff,360000);
  await f.api.step(controller,{...step,revision:1,seconds:900,requestId:randomUUID()});
  await f.update(4,order.id,'online',1260000);
  assert.deepEqual(await f.api.execute(who,car,stop),original);
  const state=await f.api.state(admin,car);
  assert.equal(state.clock.at,1260000);
  assert.equal(state.order?.phase,'return_pending');
  assert.equal(state.order?.cutoff,360000);
  assert.equal(state.occupied,true);
});

test('后台任务超时重新接管，旧处理人不能确认，失败退避后可继续',async()=>{
  const f=fixture();
  await f.update(1,null);
  await f.api.execute(who,car,reserve());
  const event=scopedKey(who,'event',car,1);
  const first=await f.leases.claim(who,event);
  assert.equal(await f.leases.claim(who,event),null);
  f.advance(30001);
  const second=await f.leases.claim(who,event);
  await assert.rejects(f.leases.finish(who,event,first!.lease,true),/过期/);
  assert.equal(await f.leases.finish(who,event,second!.lease,false),'pending');
  assert.equal(await f.leases.claim(who,event),null);
  f.advance(2001);
  const third=await f.leases.claim(who,event);
  assert.equal(await f.leases.finish(who,event,third!.lease,true),'done');
  assert.equal(await f.leases.claim(who,event),null);
});

async function ride() {
  const f=fixture();
  let seq=0, at=0, clockRevision=0;
  await f.update(++seq,null,'online',at,200);
  const {id}=await f.api.execute(who,car,reserve());
  const sample=(meters:number,stopped=true,link:'online'|'offline'='online')=>
    f.update(++seq,id,link,at,meters,stopped);
  const command=async(type:string)=>{
    const o=await f.api.order(who,id);
    return {type,orderId:id,revision:o.revision,requestId:randomUUID(),...(type==='end'?{quoteId:o.quoteId}:{})};
  };
  const act=async(type:string)=>f.api.execute(who,car,await command(type));
  const step=async(seconds:number)=>{
    at=(await f.api.step(controller,{requestId:randomUUID(),revision:clockRevision++,seconds})).at;
  };
  const evidence=async()=>{
    const result=await f.api.order(admin,id,true);
    if(!('evidence' in result))throw Error('missing evidence');
    return result.evidence;
  };
  await sample(200);
  await act('start');
  return {...f,id,sample,step,command,act,evidence};
}

test('B 行程只从新停稳回报开始临停，过期报价拒绝，结算与释放同事务，历史证据只读',async()=>{
  const f=await ride();
  await f.step(360);
  await f.sample(1400,false);
  assert.equal((await f.act('park')).phase,'stopping');
  await f.sample(1400,false);
  assert.equal((await f.evidence()).parking.length,0);
  await f.sample(1400);
  assert.equal((await f.api.order(who,f.id)).phase,'parked');
  await f.step(360);
  await f.sample(1400);
  assert.equal((await f.act('resume')).phase,'active');
  await f.step(120);
  await f.sample(1400);
  const prior=await f.command('end');
  await f.step(360);
  await f.sample(2600);
  await assert.rejects(f.api.execute(who,car,prior),/报价/);
  const end=await f.command('end');
  await assert.rejects(async()=>f.api.execute(who,car,{...end,totalCents:0}),/参数/);
  f.fail(true);
  await assert.rejects(f.api.execute(who,car,end),/未就绪/);
  f.fail(false);
  assert.equal((await f.api.state(admin,car)).occupied,true);
  const done=await f.api.execute(who,car,end);
  assert.deepEqual(await f.api.execute(who,car,end),done);
  assert.equal(done.phase,'completed');
  assert.equal(done.paidCents,0);
  assert.deepEqual(done.fees,{version:'v2_20261006_page',until:1200000,durationMs:1200000,distanceMeters:2400,
    timeCents:1000,distanceCents:1500,parkingCents:800,totalCents:3300});
  assert.equal((await f.api.state(who,car)).occupied,false);
  assert.deepEqual(await f.api.order(admin,f.id),done);
  const e=await f.evidence();
  assert.deepEqual(e.parking,[{startAt:360000,endAt:720000,stopSeq:5}]);
  assert.deepEqual(e.timeline.map(t=>t.kind),['reserve','start','park','parked','resume','end']);
  assert.equal(e.settlement?.totalCents,3300);
  await assert.rejects(f.api.order({...who,subject:'other'},f.id,true),/未找到/);
  await assert.rejects(async()=>f.api.order(controller,f.id,true),/证据/);
  await assert.rejects(f.api.execute(who,car,{...end,requestId:randomUUID()}),/刷新/);
});

test('临停离线还车冻结 2100 分，推进 900 秒和重启不改价，恢复后须新停稳并由原人确认',async()=>{
  const f=await ride();
  await f.act('park');
  await f.sample(200);
  await f.step(360);
  await f.sample(200,true,'offline');
  const result=await f.act('returnOffline');
  assert.equal(result.fees?.totalCents,2100);
  await f.step(900);
  const otherApi=new ParkService(f.store,f.now);
  const frozen=await otherApi.order(who,f.id);
  assert.equal(frozen.cutoff,360000);
  assert.equal(frozen.quoteId,null);
  assert.deepEqual(frozen.fees,result.fees);
  await f.sample(200,false);
  assert.equal((await otherApi.order(who,f.id)).quoteId,null);
  await f.sample(200);
  assert.equal((await otherApi.state(admin,car)).occupied,true);
  const end=await f.command('end');
  await assert.rejects(otherApi.execute({...who,subject:'wrong'},car,end),/未找到/);
  const done=await otherApi.execute(who,car,end);
  assert.deepEqual(done.fees,result.fees);
  assert.equal(done.cutoff,360000);
  assert.equal(done.paidCents,0);
  assert.equal((await f.evidence()).parking[0].endAt,360000);
});

test('失联期间里程不增加，恢复多出 5 米后不能自动放车，迟到及跨单证据拒绝',async()=>{
  const f=await ride();
  await f.step(30);
  await f.sample(295,false);
  await f.sample(295,false,'offline');
  await f.step(60);
  const pending=await f.act('returnOffline');
  assert.equal(pending.fees?.distanceMeters,95);
  await f.sample(300);
  await f.sample(300);
  const e=await f.evidence();
  assert.equal(e.gaps[0].last.meters,295);
  assert.equal(e.gaps[0].recovered?.meters,300);
  assert.equal(e.review?.deltaMeters,5);
  assert.equal(e.trusted?.meters,295);
  assert.equal((await f.api.order(who,f.id)).quoteId,null);
  await assert.rejects(f.api.execute(who,car,{...await f.command('end'),quoteId:'0'.repeat(32)}),/核查/);
  assert.equal((await f.api.state(who,car)).occupied,true);
  assert.equal(await f.update(3,f.id),'ignored');
  await assert.rejects(f.update(8,null,'online',90000,300),/原单/);
});

test('过期和缺失的车况不得取车，超速跳变与倒退留下证据，行驶中未确认停稳不开始临停',async()=>{
  const empty=fixture();
  await assert.rejects(async()=>empty.update(1,null,'online',0,NaN),/里程/);
  await empty.update(1,null,'online',0,0,true,empty.now()-15001);
  await assert.rejects(empty.api.execute(who,car,reserve()),/不可租/);
  for(const m of [199,206]){
    const f=await ride();
    await f.act('park');
    await f.step(1);
    await f.sample(m);
    const e=await f.evidence();
    assert.equal(e.parking.length,0);
    assert.equal(e.review?.reason,'invalid_distance');
    assert.equal(e.trusted?.meters,200);
    assert.equal((await f.api.state(who,car)).occupied,true);
  }
});

test('并发请求遇到版本冲突时重试，只有一人能占车，隔离分区拒绝同一记录',async()=>{
  const f=fixture();
  await f.update(1,null);
  const responses=await Promise.allSettled([who,{...who,subject:'rider2'}].map(s=>f.api.execute(s,car,reserve())));
  assert.equal(responses.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(responses.filter(r=>r.status==='rejected'&&/占用/.test(r.reason.message)).length,1);
  await assert.rejects(f.api.state({...who,scene:'elsewhere'},car),/没有/);
  await assert.rejects(f.store.atomic({...who,scene:'elsewhere'},tx=>
    tx.get('vehicles',scopedKey(who,'vehicle',car))),/未就绪/);
});

test('演练会话绑定原账号、场景和角色，禁用、换角色、过期和撤销立即生效',async()=>{
  const f=fixture();
  let current:VerifiedSession|null={...who,expiresAt:f.now()+700000};
  const dir=new SessionDirectory(f.store,who,async()=>current,f.now);
  const digestOf=(token:string)=>createHash('sha256').update(token).digest('hex');
  const digest=digestOf((await dir.exchange('ref')).token);
  const session=await dir.lookup(digest);
  assert.ok(session);
  current=admin;
  assert.equal(await dir.lookup(digest),null);
  current=null;
  assert.equal(await dir.lookup(digest),null);
  current={...who,scene:'other'};
  await assert.rejects(dir.exchange('ref'),/身份/);
  current={...who,expiresAt:f.now()+700000};
  await dir.revoke(digest);
  assert.equal(await dir.lookup(digest),null);
  await assert.rejects(f.api.state(session,car),/身份/);
  const later=digestOf((await dir.exchange('another')).token);
  f.advance(300000);
  assert.equal(await dir.lookup(later),null);
});

test('后台扫描按场景和到期时间执行，逾期接管，投递失败五次后转人工，视图版本不倒退',async()=>{
  const f=await ride();
  const scan=dueEvents(f.db);
  const mark=refreshView(f.store);
  const worker=new EventWorker(who,f.leases,scan,mark,f.now);
  const first=scopedKey(who,'event',car,1);
  await f.leases.claim(who,first);
  await worker.runOnce();
  f.advance(30001);
  await worker.runOnce();
  const view=await f.store.atomic(who,tx=>tx.get<{revision:number}>('views',scopedKey(who,'view',car)));
  assert.equal(view?.revision,2);
  await assert.rejects(f.act('park'),/不能申请/);
  await f.sample(200);
  await f.act('park');
  const failed=new EventWorker(who,f.leases,scan,async()=>{throw Error('delivery failed');},f.now);
  for(let i=0;i<5;i++){
    await assert.rejects(failed.runOnce(),/未就绪/);
    assert.deepEqual(await scan(who,f.now()),[]);
    f.advance(1000*2**i);
  }
  const event=await f.store.atomic(who,tx=>tx.get<{status:string}>('events',scopedKey(who,'event',car,3)));
  assert.equal(event?.status,'review');
  assert.deepEqual(await scan(who,f.now()),[]);
});

test('独立进程入口仅监听回环，原订单及证据可读，禁止外部签发和撤销后读取',async()=>{
  const f=await ride();
  const runtime=await startParkServer({database:f.db,scope:who,resolve:async()=>admin,port:0});
  try {
    const address=runtime.server.address();
    assert.ok(address && typeof address==='object');
    assert.equal(address.address,'127.0.0.1');
    const http=request(runtime.server);
    const url='/park/v1/orders/'+f.id;
    assert.equal((await http.post('/park/v1/sessions').send({role:'admin'})).status,404);
    assert.equal((await http.get(url)).status,401);
    const {token}=await runtime.sessions.exchange('admin-session');
    const read=(path:string)=>http.get(path).set('Authorization','Bearer '+token);
    assert.equal((await read(url)).body.id,f.id);
    const result=await read(url+'/evidence');
    assert.equal(result.body.evidence.baseline.meters,200);
    assert.equal(Object.hasOwn(result.body,'owner'),false);
    await runtime.sessions.revoke(createHash('sha256').update(token).digest('hex'));
    assert.equal((await read(url)).status,401);
  } finally {await runtime.close();}
});

test('缺失断线事件也要核查超时后的新增里程，同一模拟时刻迟于命令到达的旧上报不可代替停稳',async()=>{
  const f=await ride();
  f.advance(16000);
  await f.step(30);
  await f.sample(250);
  const e=await f.evidence();
  assert.equal(e.gaps[0].cause,'expired');
  assert.equal(e.trusted?.meters,200);
  assert.equal(e.review?.deltaMeters,50);
  assert.equal((await f.api.order(who,f.id)).quoteId,null);
  const g=await ride();
  g.advance(100);
  await g.act('park');
  await assert.rejects(g.update(3,g.id,'online',0,200,true,g.now()-1),/早于/);
  assert.equal((await g.evidence()).parking.length,0);
});
