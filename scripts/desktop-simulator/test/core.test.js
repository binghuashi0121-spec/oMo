'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, samples } = require('./helpers');
const { VEHICLE, replay } = require('../simulation');
const { sites, distanceMeters, plan } = require('../routes');

for (const x of samples) test('variable ride ' + x.name + ' uses confirmed meters, one demo settlement, deterministic replay', () => {
  const { sim, rider, board, instant, control, step, message } = fixture();
  instant(); board();
  for (const [i,sec] of x.drives.entries()) {
    control('drive'); step(sec);
    if (x.stops[i]) {
      rider('park');
      const meters = sim.trip.meters;
      step(x.stops[i]);
      rider('resume');
      if (x.wait) step(x.wait);
      assert.equal(sim.trip.meters, meters);
      assert.equal(sim.vehicle.speed,0);
    }
  }
  control('stop');
  const last = message('end');
  assert.equal(sim.action('rider',last),true);
  assert.equal(sim.action('rider',last),false);
  const { order,occupied } = sim.snapshot(), f=order.settlement;
  assert.equal(occupied,false);
  assert.equal(order.sessions.length,x.stops.length);
  assert.deepEqual([f.meters,f.durationMs,f.time,f.distance,f.parking,f.total,f.paid],
    [x.meters,x.minutes * 60000,...x.fare,0]);
  assert.equal(sim.link.rejected,0);
  const saved=sim.archive();
  assert.equal(replay(saved).matches,true);
  saved.orders[0].settlement.paid=10;
  assert.equal(replay(saved).matches,false);
});
for (const [seconds,price] of [[299,0],[300,0],[301,800],[600,800],[601,1600]]) {
  test('smooth stop starts a single parking interval after exactly 3s, then ' + seconds + ' seconds', () => {
    const { sim, board, rider, control, step, message }=fixture();
    board(); control('drive'); step(12);
    const before=sim.vehicle.meters, request=message('park');
    sim.action('rider',request);
    assert.equal(sim.trip.phase,'stopping');
    assert.equal(sim.trip.sessions.length,0);
    step(2);
    assert.throws(()=>rider('resume'));
    assert.throws(()=>control('route',{mode:'preset'}));
    assert.throws(()=>rider('end'));
    step(1);
    assert.equal(sim.vehicle.meters,before+5);
    assert.equal(sim.trip.phase,'parked');
    assert.equal(sim.trip.sessions[0].startAt,sim.trip.startAt+15000);
    assert.equal(sim.action('rider',request),false);
    step(seconds); rider('resume');
    assert.equal(sim.vehicle.speed,0);
    step(10); rider('end');
    assert.equal(sim.trip.settlement.parking,price);
    assert.equal(sim.trip.settlement.parkingMs,seconds*1000);
    assert.equal(sim.trip.settlement.meters,before+5);
  });
}

test('role separation, strict payloads, stale client, idempotency collision, no cross-order write',()=>{
  const {sim,message,rider,control,board}=fixture();
  const bad=message('reserve',{vehicle:'OMO_0008'});
  assert.throws(()=>sim.action('console',bad));
  assert.throws(()=>sim.action('rider',bad));
  for(const type of ['/payment/create','/sendCommand','__proto__','constructor','publish','drive']) {
    assert.throws(()=>rider(type));
  }
  assert.throws(()=>rider('reserve',{vehicle:VEHICLE,amount:0}));
  assert.throws(()=>control('drive'));
  assert.throws(()=>control('speed',{kph:18.1}));
  assert.throws(()=>control('step',{ms:-1000}));
  assert.throws(()=>control('clock',{paused:'yes',rate:10}));
  assert.throws(()=>control('route',{mode:'road',to:{latitude:1,longitude:1}}));
  assert.throws(()=>control('route',{mode:'direct',to:{latitude:NaN,longitude:112}}));
  const first=message('reserve',{vehicle:VEHICLE});
  sim.action('rider',first);
  assert.throws(()=>sim.action('rider',{...first,type:'start',args:{}}));
  assert.throws(()=>sim.action('rider',{...message('start'),run:'expired1'}));
  assert.throws(()=>sim.action('rider',{...message('start'),order:'different'}));
  const start=message('start');
  rider('cancel');
  board();
  assert.throws(()=>sim.action('rider',start));
  assert.equal(sim.orders.length,2);
  assert.equal(sim.trip.phase,'active');
});

test('board, park, resume, end at one frozen timestamp; motion requires explicit drive',()=>{
  const {sim,board,rider,control}=fixture(); board(); rider('park');
  assert.throws(()=>control('drive'));
  rider('resume'); rider('park'); rider('resume'); rider('end');
  assert.equal(sim.trip.sessions.length,2);
  assert.equal(sim.trip.settlement.parkingMs,0);
  assert.equal(sim.trip.settlement.paid,0);
  assert.equal(sim.trip.settlement.total,1000);
});

test('same virtual time under manual step and different tick groups',()=>{
  const run=(n,rate)=>{
    const {sim,board,control}=fixture('tianma');
    board();control('drive');control('clock',{paused:false,rate});
    assert.throws(()=>control('step',{ms:1000}));
    for(let t=0;t<120000;t+=n)sim.advance(n);
    assert.equal(replay(sim.archive()).matches,true);
    return [sim.trip.meters,sim.vehicle.position,sim.snapshot().order.fee,sim.link];
  };
  assert.deepEqual(run(100,1),run(6000,60));
  assert.deepEqual(run(1000,10),run(120000,1));
});

test('lake follows bends or travels direct, reaches destination without overshoot',()=>{
  const site=sites.lake;
  for (const mode of ['road','direct']) {
    const {sim,board,control,step}=fixture();
    const to=site.points[4];
    board();control('route',{mode,to});
    const expected=sim.vehicle.route.distance;
    assert.equal(Math.round(expected),mode==='road'?331:267);
    control('drive');step(180);
    assert.equal(sim.vehicle.speed,0);
    assert.ok(distanceMeters(sim.vehicle.position,to)<0.01);
    assert.ok(Math.abs(sim.trip.meters-expected)<0.01);
    assert.equal(sim.trip.phase,'active');
    assert.throws(()=>control('drive'));
  }
});

test('manual re-entry preserves position, accepts intermediate points, never adds preview distance',()=>{
  const {sim,control,board,step}=fixture();
  const a=sites.lake.points[0],b=sites.lake.points[1];
  const to={longitude:a.longitude+0.001, latitude:a.latitude-0.0003};
  const entry={longitude:(a.longitude+b.longitude)/2,latitude:(a.latitude+b.latitude)/2};
  board();control('route',{mode:'direct',to});control('drive');step(90);
  const meters=sim.trip.meters, order=sim.trip.id;
  control('route',{mode:'road',to:b});
  const nearest=sim.vehicle.route.entry;
  control('route',{mode:'road',to:b,entry});
  assert.ok(distanceMeters(nearest,entry)>1);
  assert.equal(sim.trip.meters,meters);
  assert.ok(distanceMeters(sim.vehicle.position,to)<0.01);
  control('drive');step(200);
  assert.equal(sim.trip.id,order);
  assert.ok(Math.abs(sim.trip.meters-meters-distanceMeters(to,entry)-distanceMeters(entry,b))<0.01);
  assert.equal(replay(sim.archive()).matches,true);
});

test('no fare drift at 1.5km and long travel across the open route',()=>{
  const {sim,board,instant,control,step}=fixture('tianma');
  board();instant();control('drive');step(450);
  assert.equal(sim.trip.meters,1500);
  assert.equal(sim.snapshot().order.fee.distance,1000);
  step(1);
  assert.equal(sim.snapshot().order.fee.distance,1500);
  assert.equal(sim.link.rejected,0);
  assert.ok(plan(sites.tianma,sites.tianma.points.at(-1)).distance>100);
});

for(const key of ['offline','drift','jump','fault']) test('reject unsafe '+key+' reports; keep occupancy, no release until recovery',()=>{
  const {sim,board,instant,control,step,inject,rider}=fixture();
  board();instant();control('drive');step(5);inject(key);
  step(5);
  assert.equal(sim.snapshot().canEnd,false);
  assert.throws(()=>rider('end'));
  assert.equal(sim.trip.settlement,null);
  assert.equal(sim.snapshot().occupied,true);
  assert.ok(sim.trip.meters<20);
  rider('park');step(1);
  assert.equal(sim.trip.sessions.length,0);
  inject(key,false);
  assert.equal(sim.trip.sessions.length,1);
  rider('resume');rider('end');
  assert.equal(replay(sim.archive()).matches,true);
});

test('5s delayed stop, duplicate and late packets never double-count or release',()=>{
  const {sim,board,control,instant,step,inject,rider}=fixture();
  board();instant();control('drive');step(3);
  inject('delay');inject('duplicate');rider('park');step(4);
  assert.equal(sim.trip.phase,'stopping');
  step(1);assert.equal(sim.trip.phase,'parked');
  assert.equal(sim.trip.sessions.length,1);
  rider('resume');
  assert.throws(()=>rider('end'));
  inject('delay',false);step(7);
  assert.ok(sim.link.duplicates>0);
  assert.equal(sim.trip.meters,10);
  rider('end');assert.equal(sim.trip.sessions.length,1);
  assert.equal(replay(sim.archive()).matches,true);
});

test('low battery denies pickup, stops movement but permits a verified return',()=>{
  const {sim,rider,board,control,instant,step,inject}=fixture();
  inject('low');assert.throws(()=>rider('reserve',{vehicle:VEHICLE}));
  inject('low',false);board();instant();control('drive');step(2);inject('low');
  assert.throws(()=>control('drive'));
  assert.equal(sim.snapshot().vehicle.battery,7);
  rider('end');assert.equal(sim.snapshot().available,false);
  inject('low',false);assert.equal(sim.snapshot().available,true);
});
