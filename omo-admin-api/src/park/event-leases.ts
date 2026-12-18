import { ChangeKind, Order, Vehicle, actions, unavailable } from './trip';
import { randomUUID } from 'node:crypto';
import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { ParkStore, ParkTx, Scope, scopedKey } from './simulation-store';

export type Change = {
  id:string; vehicleId:string; orderId:string; revision:number;
  kind:ChangeKind;
  receivedAt:number; simulatedAt:number; telemetrySeq:number;
};
type Event = Change & {
  status:'pending'|'claimed'|'done'|'review'; attempts:number; nextAt:number; lease?:string|null;
};
const maxAttempts=5;
async function read(tx:ParkTx,scope:Scope,id:string) {
  const item=await tx.get<Event>('events',id);
  if (!item || id!==item.id || id!==scopedKey(scope,'event',item.vehicleId,item.revision) ||
      !/^OMO_SIM_[A-Z0-9_]{1,48}$/.test(item.vehicleId) || !/^[a-f0-9]{32}$/.test(item.orderId) ||
      !Number.isSafeInteger(item.revision) || item.revision<1 ||
      !Number.isSafeInteger(item.attempts) || item.attempts<0 || !Number.isSafeInteger(item.nextAt) ||
      ![...actions,'parked','lost','recovered','distanceReview'].includes(item.kind) ||
      !['pending','claimed','done','review'].includes(item.status)) {
    throw new ServiceUnavailableException('待处理事件不完整');
  }
  return item;
}

// Read the event slot before any writes, including transitions initiated by telemetry.
export async function storeChange(tx:ParkTx, scope:Scope, v:Vehicle, o:Order, kind:ChangeKind,
  simulatedAt:number, receivedAt:number) {
  const id=scopedKey(scope,'event',v.id,v.revision);
  if (!Number.isSafeInteger(v.revision) || o.revision!==v.revision ||
      o.timeline.length>=2048 || await tx.get('events',id)) unavailable();
  o.timeline.push({kind,revision:v.revision,at:simulatedAt,receivedAt,seq:v.telemetrySeq});
  const event:Event={id,vehicleId:v.id,orderId:o.id,revision:v.revision,kind,receivedAt,simulatedAt,
    telemetrySeq:v.telemetrySeq,status:'pending',attempts:0,nextAt:receivedAt};
  await tx.put('vehicles',scopedKey(scope,'vehicle',v.id),v);
  await tx.put('orders',o.id,o);
  await tx.put('events',id,event);
}

// Only for rebuilding views / notifying scoped readers. A crash after delivery
// can lead to redelivery. Consumers deduplicate by event ID and compare the
// per-vehicle revision. Never translate these events into car or money actions.
export class EventLeases {
  constructor(private readonly store:ParkStore,private readonly clock:()=>number=Date.now) {}

  claim(scope:Scope,id:string) {
    return this.store.atomic(scope,async tx=>{
      const event=await read(tx,scope,id);
      const now=this.clock();
      if(event.status==='done'||event.status==='review'||event.nextAt>now)return null;
      if(event.attempts>=maxAttempts){
        await tx.put('events',id,{...event,status:'review',lease:null});
        return null;
      }
      const lease=randomUUID();
      await tx.put('events',id,{...event,status:'claimed',attempts:event.attempts+1,lease,nextAt:now+30000});
      // Revision only. Clients re-read under their own permissions.
      return {id,vehicleId:event.vehicleId,revision:event.revision,lease};
    });
  }
  finish(scope:Scope,id:string,lease:string,successful:boolean) {
    return this.store.atomic(scope,async tx=>{
      const event=await read(tx,scope,id);
      const now=this.clock();
      if(event.status!=='claimed'||!lease||event.lease!==lease||event.nextAt<=now)
        throw new ConflictException('处理权已过期');
      const status=successful?'done':event.attempts>=maxAttempts?'review':'pending';
      await tx.put('events',id,{...event,status,lease:null,nextAt:now+1000*2**(event.attempts-1)});
      return status;
    });
  }
}
