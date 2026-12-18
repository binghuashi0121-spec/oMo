// Server-side only. Deliberately no SDK initialization, environment fallback,
// shared business collections, or runtime path to the desktop SQLite adapter.
import { createHash } from 'node:crypto';
import { HttpException, ServiceUnavailableException } from '@nestjs/common';

export const target = Object.freeze({
  env: 'omo-new-staging-d8fzvpuu8a129872', appId: 'wx5a2a75a6b09155e7', mode: 'simulation',
} as const);
export type Scope = { scenicAreaId: string; scene: string };
export type Collection = 'vehicles' | 'orders' | 'receipts' | 'events' | 'clocks' | 'sessions' | 'views';
const names = Object.freeze({
  clocks: 'park_sim_clocks', vehicles: 'park_sim_vehicles', orders: 'park_sim_orders',
  receipts: 'park_sim_receipts', events: 'park_sim_events',
  sessions: 'park_sim_sessions', views: 'park_sim_views',
});
export function key(...parts: (string|number)[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0,32);
}
export const scopedKey = (scope: Scope, ...parts: (string|number)[]) =>
  key(target.env, target.appId, target.mode, scope.scenicAreaId, scope.scene, ...parts);

export interface ParkTx {
  get<T extends object>(name: Collection, id: string): Promise<T | null>;
  put(name: Collection, id: string, data: object): Promise<void>;
}
export interface ParkStore {
  atomic<T>(scope: Scope, fn: (tx: ParkTx) => Promise<T>): Promise<T>;
}

// Structural subset of the Node SDK installed in omo-admin-api. Require
// document transactions, not a plain collection reference or a SQL connection.
interface Document {
  get(): Promise<{data?: unknown; code?: unknown}>;
  set(data: object): Promise<{code?: unknown; updated?:number; upserted?:{_id:string}[]}>;
}
interface DocumentTransaction {
  collection(name: string): {doc(id: string): Document};
}
export interface Database {
  config: {env?: string; envName?: string; throwOnCode?: boolean};
  runTransaction(fn: (tx: DocumentTransaction) => Promise<void>): Promise<unknown>;
}
function unavailable(): never { throw new ServiceUnavailableException('模拟存储未就绪，请查询原订单'); }
export function assertScope(scope: Scope) {
  if (![scope?.scene, scope?.scenicAreaId].every(v=>typeof v==='string' && /^[a-zA-Z0-9_-]{1,64}$/.test(v)))
    unavailable();
}

export function checkDatabase(database:Database) {
  const {env,envName,throwOnCode}=database.config;
  if ((env || envName) !== target.env || (envName && envName !== target.env) || throwOnCode !== true)
    unavailable();
}

export class CloudSimulationStore implements ParkStore {
  constructor(private readonly database: Database) {}
  async atomic<T>(scope: Scope, fn: (tx: ParkTx) => Promise<T>): Promise<T> {
    assertScope(scope);
    checkDatabase(this.database);
    const partition = scopedKey(scope,'partition');
    // Some SDK versions resolve the transaction itself with void. Capture only
    // the last successful attempt and return nothing until commit resolves.
    let committed: {value:T} | undefined;
    try {
      const result = await this.database.runTransaction(async transaction => {
        committed = undefined;
        function doc(name: Collection, id: string) {
          if (!Object.hasOwn(names,name) || !/^[a-f0-9]{32}$/.test(id)) unavailable();
          return transaction.collection(names[name]).doc(id);
        }
        let writing=false;
        const read = new Set<string>();
        const tx: ParkTx = {
          async get<R extends object>(name: Collection,id: string) {
            if (writing) unavailable();
            const response = await doc(name,id).get();
            if (response.code || !Object.hasOwn(response,'data')) unavailable();
            const rows = response.data;
            if (Array.isArray(rows) && rows.length>1) unavailable();
            const row = Array.isArray(rows) ? rows[0] : rows;
            read.add(name+'/'+id);
            if (row === null || (Array.isArray(rows) && !rows.length)) return null;
            if (!row || row._id !== id || row.partition !== partition || row.simulated !== true ||
              row.schema !== 1 || !row.value || typeof row.value!=='object' || Array.isArray(row.value)) unavailable();
            return row.value as R;
          },
          async put(name,id,data) {
            // Reading even an absent receipt/order first is essential to
            // detect write conflicts. Never blind-upsert another partition.
            if (!read.delete(name+'/'+id)) unavailable();
            writing=true;
            const response = await doc(name,id).set({schema:1,partition,simulated:true,value:data});
            if (!response || response.code || !(response.updated===1 ||
                (response.upserted?.length===1 && response.upserted[0]._id===id))) unavailable();
          },
        };
        committed = {value: await fn(tx)};
      });
      if (!committed || (result && typeof result==='object' && 'code' in result && result.code)) unavailable();
      return committed.value;
    } catch (err) {
      if (err instanceof HttpException) throw err;
      return unavailable();
    }
  }
}
