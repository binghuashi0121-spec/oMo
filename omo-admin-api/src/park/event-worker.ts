import { ServiceUnavailableException } from '@nestjs/common';
import { EventLeases } from './event-leases';
import { assertScope, checkDatabase, Database, ParkStore, Scope, scopedKey } from './simulation-store';
import { counter, isId, unavailable } from './trip';

interface Query {
  orderBy(field:string,direction:'asc'):Query;
  limit(n:number):Query;
  get():Promise<{data?:unknown; code?:unknown}>;
}
export interface ScanDatabase extends Database {
  command:{lte(n:number):unknown};
  collection(name:string):{where(filters:object):Query};
}
type Refresh={id:string; vehicleId:string; revision:number};
type Deliver=(scope:Scope,notification:Refresh)=>Promise<void>;
export type Scan=(scope:Scope,now:number)=>Promise<string[]>;

// Keep pending and abandoned claims independently visible. The query is only
// a hint; the transaction revalidates the row and lease before delivering.
export function dueEvents(db:ScanDatabase):Scan {
  return async (scope,now)=>{
    assertScope(scope);
    checkDatabase(db);
    const partition=scopedKey(scope,'partition');
    const ids=new Set<string>();
    for(const status of ['claimed','pending']){
      const res=await db.collection('park_sim_events').where({
        partition,'value.status':status,'value.nextAt':db.command.lte(now),
      }).orderBy('value.nextAt','asc').limit(20).get();
      if(res.code||!Array.isArray(res.data)||res.data.length>20) return unavailable();
      for(const r of res.data){
        if(!isId(r?._id)||r.partition!==partition||r.schema!==1||r.simulated!==true||
          r.value?.status!==status || r._id!==r.value.id || !counter(r.value.nextAt) || r.value.nextAt>now)
          return unavailable();
        ids.add(r._id);
      }
    }
    return [...ids];
  };
}

// Persist a high-water mark, not a vehicle command or an external notification.
// Replaying old events after a crash cannot rewind a newer view.
export function refreshView(store:ParkStore):Deliver {
  return (scope,n)=>store.atomic(scope,async tx=>{
    const id=scopedKey(scope,'view',n.vehicleId);
    const old=await tx.get<Refresh>('views',id);
    if(old && (old.vehicleId!==n.vehicleId||!counter(old.revision)||
       old.id!==scopedKey(scope,'event',old.vehicleId,old.revision)))return unavailable();
    if(!old || old.revision<n.revision) await tx.put('views',id,n);
  });
}

export class EventWorker {
  private task:Promise<void>|undefined;
  private timer?:NodeJS.Timeout;
  private active=false;
  constructor(private readonly scope:Scope, private readonly leases:EventLeases,
    private readonly scan:Scan, private readonly deliver:Deliver, private readonly now=Date.now) {
    assertScope(scope);
  }

  private async drain() {
    const ids=await this.scan(this.scope,this.now());
    let failed=false;
    for(const id of ids) {
      try {
        const claim=await this.leases.claim(this.scope,id);
        if(!claim) continue;
        let ok=false;
        try {
          await this.deliver(this.scope,{id,revision:claim.revision,vehicleId:claim.vehicleId});
          ok=true;
        } catch {failed=true;}
        await this.leases.finish(this.scope,id,claim.lease,ok);
      } catch {failed=true;}
    }
    if(failed)throw new ServiceUnavailableException('演练视图更新未就绪');
  }

  runOnce(){
    return this.task??=this.drain().finally(()=>{this.task=undefined;});
  }
  start(onFailure:()=>void) {
    if(this.active)throw new Error('后台任务已启动');
    this.active=true;
    const poll=async()=>{
      try {await this.runOnce();}
      catch {onFailure();}
      if(this.active)this.timer=setTimeout(poll,2000);
    };
    void poll();
  }
  async stop() {
    this.active=false;
    clearTimeout(this.timer);
    await this.task?.catch(()=>undefined);
  }
}
