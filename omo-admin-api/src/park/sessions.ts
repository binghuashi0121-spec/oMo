import { createHash, randomBytes } from 'node:crypto';
import { UnauthorizedException } from '@nestjs/common';
import { ParkStore, ParkTx, Scope, assertScope, scopedKey, target } from './simulation-store';

export type VerifiedSession = Scope & {
  env:string; appId:string; mode:string; audience:'park-api'; role:'rider'|'admin'|'console';
  subject:string; expiresAt:number; grantId?:string;
};
export type SessionLookup = (digest:string)=>Promise<VerifiedSession|null>;
// Trusted server adapter: accepts an opaque, non-secret record reference only.
// It must check the original login, password-change flag and scene membership.
// This cannot be replaced with parameters from a public HTTP request.
export type ResolveIdentity = (reference:string)=>Promise<VerifiedSession|null>;
type Grant = {reference:string; digest:string; owner:string; issuedAt:number; expiresAt:number; revoked:boolean};
const lifetime=5*60_000;
const denied=():never=>{throw new UnauthorizedException('需要有效的演练身份');};

export function authority(session:VerifiedSession, now:number) {
  if (!session || !Number.isSafeInteger(session.expiresAt) || session.expiresAt<=now ||
    session.audience!=='park-api' || session.env!==target.env || session.mode!==target.mode ||
    session.appId!==target.appId || !['admin','console','rider'].includes(session.role) ||
    ![session.scene,session.scenicAreaId,session.subject].every(s=>typeof s==='string'&&/^[a-zA-Z0-9_-]{1,64}$/.test(s)))
    denied();
  return scopedKey(session,'owner',session.role,session.subject);
}

function valid(g:Grant|null,now:number):g is Grant {
  return !!g && g.revoked===false && Number.isSafeInteger(g.issuedAt) && g.issuedAt<=now &&
    Number.isSafeInteger(g.expiresAt) && now<g.expiresAt && g.expiresAt-g.issuedAt<=lifetime &&
    /^[a-f0-9]{64}$/.test(g.digest) && /^[a-zA-Z0-9_-]{1,96}$/.test(g.reference);
}
// Repeat the revocation check inside the same transaction as a mutation.
export async function guard(tx:ParkTx,session:VerifiedSession,now:number) {
  const owner=authority(session,now);
  if(session.grantId!==undefined) {
    const g=await tx.get<Grant>('sessions',session.grantId);
    if(!valid(g,now)||g.owner!==owner||g.expiresAt<session.expiresAt ||
       scopedKey(session,'grant',g.digest)!==session.grantId) denied();
  }
}

export class SessionDirectory {
  constructor(private readonly store:ParkStore, private readonly scope:Scope,
    private readonly resolve:ResolveIdentity, private readonly now=Date.now) {
    assertScope(scope);
    if(typeof resolve!=='function') throw new Error('缺少上游身份与成员核验');
  }
  private async identity(reference:string) {
    const identity=await this.resolve(reference);
    if(!identity || identity.scene!==this.scope.scene || identity.scenicAreaId!==this.scope.scenicAreaId)
      return null;
    try { return {identity, owner:authority(identity,this.now())}; }
    catch {return null;}
  }
  async exchange(reference:string) {
    if(typeof reference!=='string'||!/^[a-zA-Z0-9_-]{1,96}$/.test(reference)) return denied();
    const identity=await this.identity(reference);
    if(!identity) return denied();
    const token=randomBytes(32).toString('base64url');
    const digest=createHash('sha256').update(token).digest('hex');
    const id=scopedKey(this.scope,'grant',digest);
    const issuedAt=this.now();
    const expiresAt=Math.min(issuedAt+lifetime,identity.identity.expiresAt);
    const grant:Grant={digest,owner:identity.owner,reference,issuedAt,expiresAt,revoked:false};
    await this.store.atomic(this.scope,async tx=>{
      if(await tx.get('sessions',id)||!valid(grant,this.now())) denied();
      await tx.put('sessions',id,grant);
    });
    return {token,expiresAt};
  }
  readonly lookup:SessionLookup=async digest=>{
    if(!/^[a-f0-9]{64}$/.test(digest))return null;
    const grantId=scopedKey(this.scope,'grant',digest);
    const grant=await this.store.atomic(this.scope,tx=>tx.get<Grant>('sessions',grantId));
    if(!valid(grant,this.now())||grant.digest!==digest) return null;
    const current=await this.identity(grant.reference);
    if(!current||current.owner!==grant.owner||!valid(grant,this.now())) return null;
    return {...current.identity,grantId,expiresAt:Math.min(grant.expiresAt,current.identity.expiresAt)};
  };
  revoke(digest:string) {
    if(!/^[a-f0-9]{64}$/.test(digest)) return denied();
    const id=scopedKey(this.scope,'grant',digest);
    return this.store.atomic(this.scope,async tx=>{
      const g=await tx.get<Grant>('sessions',id);
      if(g && g.digest===digest && !g.revoked) await tx.put('sessions',id,{...g,revoked:true});
    });
  }
}
