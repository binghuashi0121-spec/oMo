import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ParkStore, ParkTx, Scope, scopedKey, key } from './simulation-store';

import { Vehicle, Order, ActionKind, actions, conflict, unavailable, counter, isId, meter, linked,
  visible, evidence, fare, closed, newOrder, readyToEnd, closeParking } from './trip';
import { authority, guard, VerifiedSession } from './sessions';
import { storeChange } from './event-leases';
export type { VerifiedSession } from './sessions';
export type { Vehicle } from './trip';

type Action = {requestId:string; revision:number; orderId:string|null; type:ActionKind; quoteId?:string};
type Receipt = {fingerprint:string; result:ReturnType<typeof visible>};
const invalid = (): never => { throw new BadRequestException('模拟操作参数无效'); };
export const vehicleId = (id:string) => {
  if (typeof id !== 'string' || !/^OMO_SIM_[A-Z0-9_]{1,48}$/.test(id)) invalid();
  return id;
};
const requestId=(id:unknown)=>typeof id==='string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id);
export type SceneClock = {at:number;revision:number;paused:true};
export async function readClock(tx:ParkTx,scope:Scope) {
  const clock=await tx.get<SceneClock>('clocks',scopedKey(scope,'clock'));
  if (!clock || clock.paused!==true || !counter(clock.at) || !counter(clock.revision)) return unavailable();
  return clock;
}
function action(input:unknown) {
  if (!input || typeof input!=='object' || Array.isArray(input)) invalid();
  const a=input as Action;
  const shape=a.type==='end'?'orderId,quoteId,requestId,revision,type':'orderId,requestId,revision,type';
  if (Object.keys(a).sort().join(',')!==shape || !requestId(a.requestId) ||
      !counter(a.revision) || !actions.includes(a.type) || (a.type==='end'&&!isId(a.quoteId)) ||
      (a.type==='reserve' ? a.orderId!==null : !isId(a.orderId))) invalid();
  return a;
}
export function requireVehicle(v:Vehicle|null,id:string) {
  if (!v) throw new NotFoundException('当前场景没有该模拟车');
  if (v.id!==id || !counter(v.revision) || !counter(v.simulatedAt) || !counter(v.telemetrySeq) ||
      !counter(v.validUntil) || typeof v.confirmedStopped!=='boolean' || typeof v.ready!=='boolean' ||
      (v.meteredAt!==null && (!counter(v.meteredAt)||v.meteredAt>v.simulatedAt)) ||
      (v.odometerMeters===null ? v.meteredAt!==null : (!meter(v.odometerMeters)||v.meteredAt===null)) ||
      (v.reportOrderId!==null && !isId(v.reportOrderId)) || (v.orderId!==null && !isId(v.orderId)) ||
      !['online','offline','unknown'].includes(v.connection)) unavailable();
  return v;
}
// No timer, no process lock, no external send in a transaction. Commands on
// different vehicles have separate conflict keys. Time and claims are supplied
// by trusted adapters. A retry must use the same request ID and payload.
export class ParkService {
  constructor(private readonly store:ParkStore,private readonly clock:()=>number=Date.now) {}

  step(session:VerifiedSession,input:unknown) {
    const owner=authority(session,this.clock());
    if(session.role!=='console')throw new ForbiddenException('仅驾驶控制台可推进模拟时间');
    const a=input as {requestId:string;revision:number;seconds:number};
    if(!a || Object.keys(a).sort().join(',')!=='requestId,revision,seconds' || !requestId(a.requestId) ||
       !counter(a.revision) || !Number.isInteger(a.seconds) || a.seconds<1 || a.seconds>3600)invalid();
    const receipt=scopedKey(session,'clock-step',owner,a.requestId);
    const fingerprint=key(a.revision,a.seconds);
    return this.store.atomic(session,async tx=>{
      await guard(tx,session,this.clock());
      const prior=await tx.get<{fingerprint:string;result:SceneClock}>('receipts',receipt);
      if(prior) {
        if(prior.fingerprint!==fingerprint)conflict('请求编号已用于其他推进操作');
        return prior.result;
      }
      const clock=await readClock(tx,session);
      if(clock.revision!==a.revision)conflict('模拟时间已变化，请刷新');
      const result:SceneClock={at:clock.at+a.seconds*1000,revision:clock.revision+1,paused:true};
      if(!counter(result.at)||!counter(result.revision))invalid();
      await tx.put('clocks',scopedKey(session,'clock'),result);
      await tx.put('receipts',receipt,{fingerprint,result});
      return result;
    });
  }

  state(session:VerifiedSession,id:string) {
    const owner=authority(session,this.clock());
    const slot=scopedKey(session,'vehicle',vehicleId(id));
    return this.store.atomic(session,async tx=>{
      await guard(tx,session,this.clock());
      const v=requireVehicle(await tx.get<Vehicle>('vehicles',slot),id);
      const order=v.orderId ? linked(await tx.get<Order>('orders',v.orderId),v) : null;
      const allowed=order && (session.role!=='rider'||order.owner===owner);
      const clock=await readClock(tx,session);
      return {vehicleId:id,scene:session.scene,clock,revision:v.revision,occupied:!!order,
        connection:v.connection==='online' && v.validUntil<=this.clock()?'unknown':v.connection,
        order:allowed ? visible(order,clock.at,session.role==='rider' && !!readyToEnd(order,v,clock.at,this.clock())) : null,simulated:true};
    });
  }

  order(session:VerifiedSession,id:string,withEvidence=false) {
    const owner=authority(session,this.clock());
    if(!isId(id)) invalid();
    if(withEvidence && session.role==='console')throw new ForbiddenException('控制台无计费证据权限');
    return this.store.atomic(session,async tx=>{
      await guard(tx,session,this.clock());
      const o=await tx.get<Order>('orders',id);
      if(!o || o.id!==id || (session.role==='rider'&&o.owner!==owner))
        throw new NotFoundException('未找到当前订单');
      const clock=await readClock(tx,session);
      let canEnd=false;
      if(!closed(o)){
        const v=requireVehicle(await tx.get<Vehicle>('vehicles',scopedKey(session,'vehicle',vehicleId(o.vehicleId))),o.vehicleId);
        linked(o,v);
        canEnd=session.role==='rider' && !!readyToEnd(o,v,clock.at,this.clock());
      }
      const result=visible(o,clock.at,canEnd);
      return withEvidence ? {...result,evidence:evidence(o)} : result;
    });
  }

  execute(session:VerifiedSession,id:string,input:unknown) {
    const receivedAt=this.clock();
    const owner=authority(session,receivedAt);
    if(session.role!=='rider')throw new ForbiddenException('仅限本单游客');
    const a=action(input);
    const slot=scopedKey(session,'vehicle',vehicleId(id));
    const receiptId=scopedKey(session,'receipt',owner,a.requestId);
    const fingerprint=key(id,a.type,a.orderId??'',a.revision,a.quoteId??'');
    const orderId=a.orderId??scopedKey(session,'order',receiptId);
    return this.store.atomic(session,async tx=>{
      await guard(tx,session,this.clock());
      const prior=await tx.get<Receipt>('receipts',receiptId);
      if(prior){
        if(prior.fingerprint!==fingerprint)conflict('请求编号已用于其他操作');
        if(prior.result?.id!==orderId || prior.result.vehicleId!==id || prior.result.simulated!==true ||
          prior.result.paidCents!==0)unavailable();
        return prior.result;
      }
      const v=requireVehicle(await tx.get<Vehicle>('vehicles',slot),id);
      if(a.type==='reserve' && v.orderId)conflict('车辆已被占用');
      if(a.orderId!==v.orderId || a.revision>v.revision ||
        (a.type!=='returnOffline' && a.revision!==v.revision))conflict('请刷新原车和原订单');
      const existing=await tx.get<Order>('orders',orderId);
      const revision=v.revision+1;
      if(!counter(revision))unavailable();
      const clock=await readClock(tx,session);
      if(v.simulatedAt>clock.at)unavailable();
      const online=v.simulatedAt===clock.at && v.connection==='online' && v.validUntil>this.clock() &&
        v.telemetrySeq>0 && v.reportOrderId===v.orderId && meter(v.odometerMeters) && v.meteredAt===clock.at;
      const safe=online && v.confirmedStopped;
      let order:Order;
      if(a.type==='reserve'){
        if(existing || !safe || !v.ready)conflict('车辆尚不可租');
        order=newOrder(orderId,id,owner,revision,receivedAt);
      }else{
        order=linked(existing,v);
        if(order.owner!==owner)throw new NotFoundException('未找到当前订单');
        switch(a.type){
          case 'start':
          case 'cancel':
            if(order.phase!=='waiting_pickup'||!safe)conflict('等待新鲜的停稳证据');
            if(a.type==='cancel')order.phase='cancelled';
            else {
              if(!v.ready || !meter(v.odometerMeters))return conflict('车辆不可起步');
              order.phase='active';
              order.startedAt=clock.at;
              order.startSeq=v.telemetrySeq;
              order.baseline=order.trusted={meters:v.odometerMeters,at:clock.at,seq:v.telemetrySeq};
            }
            break;
          case 'park':
            if(order.phase!=='active'||!online||order.review)conflict('当前不能申请临停');
            order.phase='stopping';
            order.parkingRequestSeq=v.telemetrySeq;
            break;
          case 'resume':
            if(order.phase!=='parked'||!safe||order.review||!v.ready)conflict('等待临停和停稳核实');
            closeParking(order,clock.at);
            order.phase='active'; // No movement command. Only the simulator can drive again.
            break;
          case 'returnOffline':
            if(!['active','parked','stopping'].includes(order.phase)||order.cutoff!==null||
              v.connection!=='offline'||v.reportOrderId!==order.id||order.startSeq===null||
              v.telemetrySeq<=order.startSeq||order.gaps.at(-1)?.recovered!==null)
              conflict('当前订单不能重复受理或缺少离线证据');
            closeParking(order,clock.at);
            order.frozen=fare(order,clock.at);
            order.phase='return_pending';
            order.receivedAt=receivedAt;
            order.cutoff=clock.at;
            order.reviewSeq=v.telemetrySeq;
            break;
          case 'end': {
            if(!readyToEnd(order,v,clock.at,this.clock()))conflict('等待新鲜停稳证据或里程核查');
            const quote=visible(order,clock.at,true);
            if(!quote.fees||quote.quoteId!==a.quoteId)conflict('报价已变化，请核对原单');
            closeParking(order,clock.at);
            order.phase='completed';
            order.cutoff??=clock.at;
            order.completedAt=receivedAt;
            order.settlement=quote.fees;
            break;
          }
        }
        order.revision=revision;
      }
      const result=visible(order,clock.at);
      const next={...v,revision,orderId:closed(order)?null:order.id};
      await storeChange(tx,session,next,order,a.type,clock.at,receivedAt);
      await tx.put('receipts',receiptId,{fingerprint,result});
      return result;
    });
  }
}
