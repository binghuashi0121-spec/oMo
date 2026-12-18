import { BadRequestException, ConflictException } from '@nestjs/common';
import { ParkStore, Scope, scopedKey } from './simulation-store';
import { requireVehicle, vehicleId, readClock } from './park.service';
import { Order, Vehicle, ChangeKind, meter, linked, delta, counter, unavailable } from './trip';
import { storeChange } from './event-leases';

// Only the authenticated simulator adapter may publish. Link loss carries no
// new billable distance. Neither MQTT payloads nor browser data go here directly.
export type Observation = {
  vehicleId:string; orderId:string|null; seq:number; simulationTime:number; receivedAt:number;
  link:'online'|'offline'|'unknown'; stopped:boolean; ready:boolean; odometerMeters:number|null;
};
export function initialVehicle(id:string):Vehicle {
  return {id:vehicleId(id),revision:0,orderId:null,simulatedAt:0,connection:'unknown',
    confirmedStopped:false,ready:false,telemetrySeq:0,validUntil:0,reportOrderId:null,
    odometerMeters:null,meteredAt:null};
}

export class SimulationFeed {
  constructor(private readonly store:ParkStore,private readonly clock:()=>number=Date.now) {}

  record(scope:Scope,s:Observation) {
    const id=vehicleId(s.vehicleId);
    const slot=scopedKey(scope,'vehicle',id);
    if(!counter(s.seq)||s.seq<1||!counter(s.simulationTime)||!counter(s.receivedAt)||s.receivedAt>this.clock()||
       !['online','offline','unknown'].includes(s.link)||typeof s.stopped!=='boolean'||typeof s.ready!=='boolean'||
       (s.link==='online' ? !meter(s.odometerMeters) : s.odometerMeters!==null))
      throw new BadRequestException('无效模拟车况或里程');
    return this.store.atomic(scope,async tx=>{
      const v=requireVehicle(await tx.get<Vehicle>('vehicles',slot),id);
      if(s.seq<=v.telemetrySeq)return 'ignored';
      const clock=await readClock(tx,scope);
      if(v.orderId!==s.orderId||s.simulationTime<v.simulatedAt||s.simulationTime>clock.at)
        throw new ConflictException('车况与原单或模拟时间不符');
      const order=v.orderId ? linked(await tx.get<Order>('orders',v.orderId),v) : null;
      if(order && (s.simulationTime<order.timeline.at(-1)!.at || s.receivedAt<order.timeline.at(-1)!.receivedAt))
        throw new ConflictException('车况早于本次业务变更');
      const until=s.receivedAt+(s.stopped?15000:3000);
      const fresh=s.link==='online'&&until>this.clock();
      const next:Vehicle={...v,connection:fresh?'online':s.link==='offline'?'offline':'unknown',
        simulatedAt:s.simulationTime,telemetrySeq:s.seq,reportOrderId:s.orderId,
        confirmedStopped:fresh&&s.stopped,ready:fresh&&s.ready,validUntil:fresh?until:0};
      let change:ChangeKind|undefined;
      const active=order && order.phase!=='waiting_pickup' ? order : null;
      // A lost link callback may itself be dropped. A subsequent heartbeat
      // after expiry must not silently turn that interval into billed distance.
      if(active && fresh && v.connection==='online' && v.validUntil<=s.receivedAt &&
         active.gaps.at(-1)?.recovered!==null && active.trusted) {
        active.gaps.push({cause:'expired',lostAt:v.simulatedAt,lostSeq:v.telemetrySeq,
          last:active.trusted,recovered:null});
      }
      const gap=active?.gaps.at(-1);
      if(!fresh){
        if(active && gap?.recovered!==null) {
          if(!active.trusted)return unavailable();
          active.gaps.push({cause:s.link==='offline'?'offline':'unknown',lostAt:s.simulationTime,
            lostSeq:s.seq,last:active.trusted,recovered:null});
          change='lost';
        }
      }else{
        if(!meter(s.odometerMeters))return unavailable();
        const point={at:s.simulationTime,seq:s.seq,meters:s.odometerMeters};
        const distance=delta(point.meters,v.odometerMeters??point.meters);
        const elapsed=point.at-(v.meteredAt??point.at);
        // 18 km/h = 5 m/s in the desktop simulator. No movement in frozen time.
        const implausible=(v.odometerMeters!==null && point.meters<v.odometerMeters) ||
          distance>elapsed*0.005 || (elapsed===0 && point.meters!==v.odometerMeters && v.meteredAt!==null);
        if(!active && implausible)throw new ConflictException('里程倒退或超出模拟速度');
        if(active && !active.trusted)return unavailable();
        if(active && gap && gap.recovered===null) {
          gap.recovered=point;
          change='recovered';
        }
        if(active && active.trusted && !active.review){
          const deltaMeters=delta(point.meters,active.trusted.meters);
          const reason=implausible?'invalid_distance':
            (change==='recovered'||active.phase==='return_pending') && deltaMeters!==0?'unconfirmed_gap':
            active.phase==='parked' && (!s.stopped||deltaMeters!==0)?'movement_while_parked':null;
          if(reason){
            active.review={reason,sample:point,deltaMeters};
            change='distanceReview';
          }else{
            active.trusted=point;
            if(active.phase==='stopping' && active.parkingRequestSeq!==null &&
               s.seq>active.parkingRequestSeq && point.at===clock.at && next.confirmedStopped){
              active.phase='parked';
              active.parking.push({startAt:clock.at,endAt:null,stopSeq:s.seq});
              active.parkingRequestSeq=null;
              // A single sample may both reconnect and confirm parking.
              // The gap itself retains the recovery sequence and timestamp.
              change='parked';
            }
          }
        }
        if(!active?.review) {
          next.odometerMeters=point.meters;
          next.meteredAt=point.at;
        }else {
          next.ready=false;
        }
      }
      if(change && active){
        active.revision=++next.revision;
        await storeChange(tx,scope,next,active,change,s.simulationTime,s.receivedAt);
      }else{
        await tx.put('vehicles',slot,next);
        if(active && fresh)await tx.put('orders',active.id,active);
      }
      return 'updated';
    });
  }
}
