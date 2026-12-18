'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {fixture}=require('./helpers');
const {sites,point,distanceMeters}=require('../routes');
const {replay,VEHICLE}=require('../simulation');
const {view}=require('../server');
const {adminRead}=require('../admin');

test('456 smooth direct paths arrive to millimetre accuracy, including diagonal and split legs',()=>{
  let cases=0;
  for(const angle of [0,.1,1.1,2.2,3.14,3.9,-1,-2])
    for(const meters of [.011,.02,.07,.3,.75,1.001,4,9.99,30,200,876,915])
      for(const kph of [0.1,3.5,10,12,18]) {
        if(meters*3.6/kph>1350)continue;
        const {sim,board,control,step}=fixture();
        board();
        const p=sites.lake.points[0];
        const to=point(p.longitude+meters*Math.sin(angle)/98000,p.latitude+meters*Math.cos(angle)/111194);
        const expected=distanceMeters(p,to);
        control('route',{mode:'direct',to});control('speed',{kph});control('drive');
        step(Math.ceil(expected*3.6/kph)+15);
        assert.equal(sim.vehicle.stopped,true);
        assert.ok(distanceMeters(sim.vehicle.position,to)<.0001);
        assert.ok(Math.abs(sim.trip.meters-expected)<.001);
        assert.equal(sim.link.rejected,0);
        cases++;
      }
  assert.equal(cases,456);
});

test('zero as target stays zero until set again, no parking, still requires manual departure',()=>{
  const {sim,board,control,step,rider}=fixture();
  board();control('drive');step(12);
  control('speed',{kph:0});step(3);
  assert.equal(sim.vehicle.speed,0);
  assert.equal(sim.vehicle.speedKph,0);
  assert.equal(sim.trip.meters,40);
  assert.equal(sim.trip.sessions.length,0);
  assert.throws(()=>control('drive'));
  control('speed',{kph:6});step(2);
  assert.equal(sim.trip.meters,40);
  control('drive');step(3);
  assert.equal(sim.vehicle.speed,6);
  control('stop');step(2);
  rider('end');assert.equal(sim.trip.settlement.paid,0);
});

test('same virtual 300 seconds at 1, 10 and 60×, and exact one-hour max step',()=>{
  const drive=(rate,ms)=>{
    const {sim,board,control,instant}=fixture('tianma');
    board();instant();control('drive');
    if(!rate)control('step',{ms});
    else{
      control('clock',{rate,paused:false});
      for(let elapsed=0;elapsed<ms;elapsed+=rate*100)sim.advance(Math.min(rate*100,ms-elapsed));
      control('clock',{rate,paused:true});
    }
    return [sim.vehicle.position,sim.trip.meters,sim.battery,sim.snapshot().order.fee,sim.link];
  };
  const target=drive(0,300000);
  assert.equal(target[1],1000);
  for(const rate of [1,10,60])assert.deepEqual(drive(rate,300000),target);
  const oneHour=drive(0,3600000);
  assert.equal(oneHour[1],12000);
  assert.equal(oneHour[4].rejected,0);
});

test('last accepted telemetry and authorized role boundaries during a fault',()=>{
  const {sim,board,control,instant,step,inject,rider}=fixture();
  board();instant();control('drive');step(6);
  const before=sim.last;inject('jump');step(8);
  const raw=view(sim,'console');
  assert.equal(raw.raw.meters,before.meters+2500);
  for(const role of ['rider','admin']){
    const s=view(sim,role);
    assert.equal(s.vehicle.meters,before.meters);
    assert.equal(s.vehicle.speed,before.speed);
    assert.equal(s.vehicle.target,undefined);
    assert.equal(s.route,undefined);
    assert.equal(s.raw,undefined);
    assert.equal(s.canEnd,false);
    assert.equal(s.occupied,true);
    assert.equal(s.order.fee.paid,0);
  }
  inject('jump',false);
  rider('end');
  assert.equal(sim.trip.settlement.meters,before.meters);
  assert.ok(sim.reportedTrace.length>1);
  rider('reserve',{vehicle:VEHICLE});
  assert.equal(view(sim,'rider').trace.length,1);
  assert.equal(sim.vehicle.trace.length,1);
  rider('start');
  assert.equal(sim.trip.meters,0);
  assert.equal(replay(sim.archive()).matches,true);
});

test('waiting pickup cannot transfer to a delayed or unsafe vehicle; low battery never reports available',()=>{
  const {sim,control,rider,inject,step}=fixture();
  const status=()=>adminRead(sim,'/map/vehicles',new URLSearchParams())[0].status;
  control('battery',{level:10});
  assert.equal(status(),'low_battery');
  assert.equal(sim.snapshot().available,false);
  control('battery',{level:80});
  rider('reserve',{vehicle:VEHICLE});inject('delay');
  assert.equal(sim.snapshot().canStart,false);assert.equal(sim.snapshot().canCancel,false);
  assert.throws(()=>rider('start'));assert.throws(()=>rider('cancel'));
  step(6);inject('delay',false);inject('low');
  assert.throws(()=>rider('start'));
  rider('cancel');
  assert.equal(status(),'low_battery');inject('low',false);
  assert.equal(status(),'available');
  assert.equal(sim.trip.settlement,null);
});

test('moving to the selected re-entry point alone crosses the distance threshold, never during preview',()=>{
  const p=sites.lake.points[0];
  const first=sites.lake.points[1];
  const {sim,board,control,instant,step}=fixture();
  board();instant();
  control('drive');step(435);control('stop');
  assert.equal(sim.trip.meters,1450);
  const id=sim.trip.id;
  control('route',{mode:'road',entry:first,to:p});
  control('route',{mode:'road',entry:p,to:first});
  assert.equal(sim.trip.meters,1450);
  assert.equal(sim.snapshot().order.fee.distance,1000);
  control('drive');step(15);
  assert.equal(sim.trip.meters,1500);
  assert.equal(sim.snapshot().order.fee.distance,1000);
  step(1);assert.equal(sim.snapshot().order.fee.distance,1500);
  assert.equal(sim.trip.id,id);
  assert.equal(sim.trip.sessions.length,0);
});
test('strict schemas reject optional-field markers, unknown vehicles and environmental configuration',()=>{
  const {control,rider,sim}=fixture();
  assert.throws(()=>control('route',{mode:'preset','to?':null}));
  for(const args of [{vehicle:VEHICLE,env:'other'},{vehicle:VEHICLE,paymentProvider:'wechat'},
    {vehicle:VEHICLE,command:'publish'},{vehicle:'UNKNOWN'}])assert.throws(()=>rider('reserve',args));
  assert.equal(sim.history.length,0);
  assert.equal(sim.orders.length,0);
});
test('only offline replay can read an archived return without quote fields from the original simulator',()=>{
  const {sim,board,step,rider}=fixture();
  board();step(60);
  assert.throws(()=>rider('end',{}),{status:400});
  rider('end');
  const record=sim.archive();
  assert.equal(record.schema,2);
  assert.ok(replay(record).matches);
  record.history.at(-1).input.args={};
  assert.throws(()=>replay(record),{status:400});
  record.schema=1;
  assert.ok(replay(record).matches);
  assert.deepEqual(record.history.at(-1).input.args,{});
  record.orders[0].settlement.total++;
  assert.equal(replay(record).matches,false);
});
