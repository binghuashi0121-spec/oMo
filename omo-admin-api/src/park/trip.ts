import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { key } from './simulation-store';

// The server bundle preserves this relative path and includes only this pricing file.
const pricing: {
  PRICING_VERSION: string;
  calculateTripFees(ms:number, meters:number, runtime:object, end:number): {
    timeFee:{amount:number}; distanceFee:{amount:number}; parkingFee:{amount:number}; total:number;
  };
} = require('../../../omo-mini-program/utils/tripPricing.js');

export const actions = ['reserve','start','cancel','park','resume','returnOffline','end'] as const;
export type ActionKind = typeof actions[number];
export type ChangeKind = ActionKind | 'parked' | 'lost' | 'recovered' | 'distanceReview';
export type Vehicle = {
  id:string; revision:number; orderId:string|null; simulatedAt:number;
  connection:'online'|'offline'|'unknown'; confirmedStopped:boolean; ready:boolean;
  telemetrySeq:number; validUntil:number; reportOrderId:string|null;
  odometerMeters:number|null; meteredAt:number|null;
};
type Phase = 'waiting_pickup'|'active'|'stopping'|'parked'|'return_pending'|'completed'|'cancelled';
type Meter = {at:number; seq:number; meters:number};
type Gap = {cause:'offline'|'unknown'|'expired'; lostAt:number; lostSeq:number; last:Meter; recovered:Meter|null};
type Review = {reason:'unconfirmed_gap'|'invalid_distance'|'movement_while_parked'; sample:Meter; deltaMeters:number};
type Parking = {startAt:number; endAt:number|null; stopSeq:number};
export type Fare = {
  version:string; until:number; durationMs:number; distanceMeters:number;
  timeCents:number; distanceCents:number; parkingCents:number; totalCents:number;
};
export type Order = {
  id:string; vehicleId:string; owner:string; phase:Phase; revision:number;
  createdAt:number; startedAt:number|null; cutoff:number|null; receivedAt:number|null;
  startSeq:number|null; reviewSeq:number|null; parkingRequestSeq:number|null;
  baseline:Meter|null; trusted:Meter|null; parking:Parking[]; gaps:Gap[]; review:Review|null;
  frozen:Fare|null; settlement:Fare|null; completedAt:number|null;
  timeline:{kind:ChangeKind; revision:number; at:number; receivedAt:number; seq:number}[];
};

export function newOrder(id:string, vehicleId:string, owner:string, revision:number, createdAt:number):Order {
  return {id,vehicleId,owner,revision,createdAt,phase:'waiting_pickup',startedAt:null,cutoff:null,
    receivedAt:null,startSeq:null,reviewSeq:null,parkingRequestSeq:null,baseline:null,trusted:null,
    parking:[],gaps:[],review:null,frozen:null,settlement:null,completedAt:null,timeline:[]};
}
export const unavailable = ():never => { throw new ServiceUnavailableException('车辆状态或关联记录异常'); };
export const conflict = (reason:string):never => { throw new ConflictException(reason); };
export const counter = (v:unknown):v is number => Number.isSafeInteger(v) && (v as number)>=0;
export const meter = (v:unknown):v is number =>
  typeof v==='number' && Number.isFinite(v) && v>=0 && v<=1e9;
export const isId = (id:unknown):id is string => typeof id==='string' && /^[a-f0-9]{32}$/.test(id);
export const closed = (o:Order) => o.phase==='cancelled'||o.phase==='completed';
export const validPoint = (p:Meter|null) => p && meter(p.meters)&&counter(p.at)&&counter(p.seq)&&p.seq>0;
export const delta = (a:number,b:number) => Math.round((a-b)*1e6)/1e6;

export function linked(o:Order|null,v:Vehicle) {
  if (!o || o.vehicleId!==v.id || o.id!==v.orderId || o.revision!==v.revision || !isId(o.owner) ||
      !['waiting_pickup','active','stopping','parked','return_pending'].includes(o.phase) ||
      !Array.isArray(o.timeline) || !Array.isArray(o.parking) || !Array.isArray(o.gaps) ||
      o.timeline.at(-1)?.revision!==o.revision ||
      (o.phase!=='waiting_pickup' && (!validPoint(o.baseline)||!validPoint(o.trusted))) ||
      (o.phase==='parked')!==(o.parking.at(-1)?.endAt===null) ||
      (o.phase==='return_pending')!==(o.frozen!==null && o.cutoff!==null)) return unavailable();
  return o;
}

export function closeParking(o:Order,at:number) {
  const open=o.parking.at(-1);
  if (open?.endAt===null) {
    if (at<open.startAt) unavailable();
    open.endAt=at;
  }
  o.parkingRequestSeq=null;
}

export function fare(o:Order,at:number):Fare|null {
  if(o.settlement) return o.settlement;
  if(o.frozen) return o.frozen;
  if(o.phase==='waiting_pickup'||o.phase==='cancelled') return null;
  if(!counter(o.startedAt)||!counter(at)||at<o.startedAt||!o.trusted||!o.baseline ||
     !validPoint(o.trusted)||!validPoint(o.baseline)||o.trusted.at>at ||
     o.baseline.at!==o.startedAt||o.trusted.meters<o.baseline.meters) return unavailable();
  let previous=o.startedAt;
  for (const [i,p] of o.parking.entries()) {
    if(!counter(p.startAt)||p.startAt<previous||p.startAt>at ||
      (p.endAt===null ? (i!==o.parking.length-1 || o.phase!=='parked') :
        !counter(p.endAt)||p.endAt<p.startAt||p.endAt>at)) unavailable();
    previous=p.endAt??at;
  }
  const durationMs=at-o.startedAt;
  const distanceMeters=delta(o.trusted.meters,o.baseline.meters);
  const calc=pricing.calculateTripFees(durationMs,distanceMeters,
    {parkingSessions:o.parking,isTempParking:o.phase==='parked'},at);
  const [timeCents,distanceCents,parkingCents,totalCents]=
    [calc.timeFee.amount,calc.distanceFee.amount,calc.parkingFee.amount,calc.total].map(n=>Math.round(n*100));
  if(![timeCents,distanceCents,parkingCents,totalCents].every(counter) ||
    timeCents+distanceCents+parkingCents!==totalCents) unavailable();
  return {version:pricing.PRICING_VERSION,until:at,durationMs,distanceMeters,
    timeCents,distanceCents,parkingCents,totalCents};
}
export function readyToEnd(o:Order,v:Vehicle,at:number,now:number) {
  return ['active','parked','return_pending'].includes(o.phase) && !o.review && !!o.trusted &&
    o.gaps.at(-1)?.recovered!==null && v.reportOrderId===o.id && v.orderId===o.id &&
    v.connection==='online' && v.validUntil>now && v.confirmedStopped && v.simulatedAt===at &&
    v.odometerMeters===o.trusted.meters && v.telemetrySeq===o.trusted.seq &&
    v.telemetrySeq>(o.reviewSeq??o.startSeq??0);
}
export function visible(o:Order,at:number,canEnd=false) {
  const {id,vehicleId,phase,revision,createdAt,startedAt,cutoff,receivedAt,startSeq,reviewSeq}=o;
  const fees=fare(o,at);
  const quoteId=canEnd && fees ? key('quote',id,revision,fees.version,fees.until,fees.distanceMeters,
    fees.timeCents,fees.distanceCents,fees.parkingCents,fees.totalCents) : null;
  return {id,vehicleId,phase,revision,createdAt,startedAt,cutoff,receivedAt,startSeq,reviewSeq,
    simulated:true,paidCents:0,fees,quoteId,reviewReason:o.review?.reason??null,completedAt:o.completedAt};
}

export function evidence(o:Order) {
  const {baseline,trusted,parking,gaps,review,timeline,frozen,settlement}=o;
  return {baseline,trusted,parking,gaps,review,timeline,frozen,settlement};
}
