'use strict';

// Three fixed loopback origins. The server holds all Nest sessions in memory;
// no client may select a role, database path, upstream URL, or real device.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { randomBytes, createHash, randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { openPilot } = require('./server.ts');
const { HOST, json, readBody, authenticated, render } = require('../../../scripts/desktop-simulator/server');
const { fields, assert } = require('../../../scripts/desktop-simulator/simulation');
const { APPID } = require('../../../scripts/desktop-simulator/prepare-mini');

const basePort = 64601;
const browserRoles = ['console', 'admin'];
const messages = {
  VEHICLE_OCCUPIED:'已有其他游客占车，请选择新场景。',
  WRONG_SCENE:'场景已切换，请刷新。', STALE_REVISION:'状态已变化，请检查后重试。',
  ORDER_CHANGED:'当前订单已变化，请先刷新。', INVALID_ACTION:'当前车况或费用不满足条件，请刷新后重试。',
  ROLE_FORBIDDEN:'当前身份不能执行此操作。', REQUEST_ID_REUSED:'请求编号已被不同操作使用。',
  RETURN_NEEDS_REVIEW:'还车仍待核查，车辆继续占用。', MILEAGE_UNVERIFIED:'里程待核实，请查看运营后台。',
};
function requestId(id) {
  assert(typeof id==='string' && /^[a-zA-Z0-9_-]{8,96}$/.test(id),'操作编号无效',400);
  const h=createHash('sha256').update(id).digest('hex');
  return [h.slice(0,8),h.slice(8,12),'4'+h.slice(13,16),'8'+h.slice(17,20),h.slice(20,32)].join('-');
}

async function engine(file) {
  const db=new DatabaseSync(file);
  let app;
  async function close() {
    try { await app?.close(); } finally { db.close(); }
  }
  try {
    app=await openPilot(db);
    const keys={};
    async function api(role, route, body) {
      const res=await fetch(app.url+route, {method:body?'POST':'GET', redirect:'error',
        headers:{authorization:keys[role],'content-type':'application/json'}, body:JSON.stringify(body),
        signal:AbortSignal.timeout(4000)});
      const result=await res.json();
      return {status:res.status,result};
    }
    async function identify() {
      for (const role of [...browserRoles, 'rider', 'second']) {
        keys[role]=app.issue(role==='second'?'rider':role, 'fixture-'+role);
      }
      const invite=await api('console','/invite',{});
      assert(invite.status===200,'本机场景邀请失败',503);
      for(const role of ['rider','second']) {
        const join=await api(role,'/join',invite.result);
        assert(join.status===200,'本机游客加入失败',503);
      }
    }
    await identify();
    async function send(role,route,body) {
      let reply=await api(role,route,body);
      // Only the local in-process fixture can renew its own synthetic sessions.
      if(reply.status===401){await identify();reply=await api(role,route,body);}
      if(reply.status!==200)throw Object.assign(Error(messages[reply.result.code]||'请重新检查演练状态。'),
        {status:reply.status,code:reply.result.code});
      return reply.result;
    }
    return {send, close};
  } catch(e) { await close(); throw e; }
}

const validFile = id => typeof id==='string' && /^[0-9a-f]{16}$/.test(id);
async function servePilot({root, base=basePort}) {
  const records=path.join(root,'scenes'), marker=path.join(root,'current');
  const keys={},urls={},servers=[];
  let core, current, stopped=false, restarts=0, fault='', race='', blocked=false;
  // Serialize scene changes with requests, including the final post-action read.
  let tail=Promise.resolve();
  function serial(fn) {
    const task=tail.then(fn);
    tail=task.catch(()=>{});
    return task;
  }
  function list() {
    return fs.readdirSync(records).filter(n=>/^[0-9a-f]{16}\.sqlite$/.test(n))
      .map(n=>n.slice(0,-7)).sort().reverse();
  }
  async function switchTo(id) {
    const slot=id??randomBytes(8).toString('hex');
    assert(validFile(slot),'演练编号无效',400);
    const file=path.join(records,slot+'.sqlite');
    if(id) assert(fs.lstatSync(file,{throwIfNoEntry:false})?.isFile(),'演练文件不存在',404);
    else fs.closeSync(fs.openSync(file,'wx',0o600));
    const next=await engine(file);
    const tmp=marker+'.'+randomUUID();
    try {
      fs.writeFileSync(tmp,slot,{mode:0o600,flag:'wx'});
      fs.renameSync(tmp,marker);
    } catch(e) {await next.close();throw e;}
    const old=core;
    core=next;current=slot;
    fault='';blocked=false;race='';
    await old?.close();
  }
  async function snapshot(role) {
    const s=await core.send(role,'/desktop');
    if(role==='console')s.lab={current,slots:list(),restarts,fault,race,blocked};
    return s;
  }
  async function control(input) {
    fields(input,['run','rev','op','value']);
    const state=await snapshot('console');
    assert(state.run===input.run&&state.rev===input.rev,'场景已变化，请先刷新。');
    const {op,value}=input;
    if(op==='new'&&value===null)await switchTo();
    else if(op==='switch'&&validFile(value))await switchTo(value);
    else if(op==='restart'&&value===null){
      // Reopen both Nest and SQLite; never touch a host service or another process.
      await core.close();
      core=null;
      await switchTo(current);
      restarts++;
    } else if(op==='network'&&['before','after',''].includes(value)){
      assert(!blocked||value==='','请先恢复游客连接。');
      fault=value;blocked=false;
    } else if(op==='race'&&typeof value==='boolean'){
      assert(state.available,'请在车辆空闲时开启争车。');
      race=value?'armed':'';
    } else assert(false,'不支持的演练操作',400);
    return snapshot('console');
  }
  async function command(role,input) {
    fields(input,['id','run','rev','order','type','args']);
    const {run,rev,order,type,args,id}=input;
    const payload={scene:run,rev,orderId:order,type,args,requestId:requestId(id)};
    const returning=role==='rider'&&['end','returnOffline'].includes(type);
    if(returning && fault==='before') {
      blocked=true;
      assert(false,'还车结果待确认，请在控制台恢复游客连接后查询原单。',503);
    }
    if(role==='rider'&&type==='reserve'&&race==='armed'){
      const [first,other]=await Promise.allSettled([
        core.send('rider','/actions',payload),
        core.send('second','/actions',{...payload,requestId:randomUUID()})
      ]);
      const winner=first.status==='fulfilled'?'rider':'second';
      const loser=winner==='rider'?other:first;
      const hidden=await core.send(winner==='rider'?'second':'rider','/desktop');
      const safe=loser.status==='rejected'&&loser.reason.code==='VEHICLE_OCCUPIED'&&
        hidden.occupied&&!hidden.order&&!hidden.vehicle.point&&!hidden.trace.length;
      race=safe?(winner==='rider'?'won':'lost'):'check';
      if(first.status==='rejected')throw first.reason;
    } else await core.send(role,'/actions',payload);
    if(returning && fault==='after'){
      blocked=true;
      assert(false,'还车结果待确认，请在控制台恢复游客连接后查询原单。',503);
    }
    // Replayed receipts belong to the earlier version, so always reload the latest state.
    return snapshot(role);
  }
  async function route(role,url,body) {
    if(role==='rider'&&blocked)assert(false,'连接中断，结果待确认。请在控制台恢复游客连接。',503);
    if(!body&&url.pathname==='/sim/state')return snapshot(role);
    if(body&&role!=='admin'&&url.pathname==='/sim/action')return command(role,body);
    if(body&&role==='console'&&url.pathname==='/sim/lab')return control(body);
    if(!body&&role==='admin'){
      if(/^\/sim\/report\/OMSIM[A-F0-9]{16}-\d+$/.test(url.pathname))
        return core.send(role,url.pathname.slice(4));
      if(/^\/api\/admin\/v1\/[a-zA-Z0-9/-]+$/.test(url.pathname))
        return core.send(role,'/admin'+url.pathname.slice('/api/admin/v1'.length)+url.search);
    }
    assert(false,'当前入口不支持该操作',403);
  }
  function handler(role) {
    return async (req,res)=>{
      res.setHeader('Cache-Control','no-store');
      res.setHeader('X-Content-Type-Options','nosniff');
      res.setHeader('Referrer-Policy','no-referrer');
      res.setHeader('Cross-Origin-Resource-Policy','same-origin');
      res.setHeader('Content-Security-Policy',"default-src 'none'; base-uri 'none'; frame-ancestors 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'");
      try {
        const origin=urls[role], h=req.headers;
        assert(!stopped&&core,'本地服务尚未就绪',503);
        assert(req.socket.remoteAddress===HOST&&h.host===HOST+':'+req.socket.localPort&&
          !h.forwarded&&!Object.keys(h).some(k=>k.startsWith('x-forwarded-')),'仅可从本机访问',403);
        const url=new URL(req.url,origin);
        assert(url.origin===origin&&(!h.origin||h.origin===origin),'来源不匹配',403);
        const get=req.method==='GET', page=url.pathname;
        if(role!=='rider'&&get&&(page==='/'||page.startsWith('/assets/')))
          return render(req,res,page,path.join(root,'web'),role,keys[role],urls);
        if(role==='rider'&&page==='/sim/session'&&req.method==='POST'&&h['x-omo-preview']===APPID){
          await readBody(req);
          return json(res,{access:keys.rider});
        }
        assert(authenticated(req,keys[role]),'演练入口已更新，请重新连接。',403);
        assert(get||req.method==='POST','方法不支持',405);
        const body=get?null:await readBody(req);
        assert(get||body&&typeof body==='object','请求无效',400);
        json(res,await serial(()=>route(role,url,body)));
      } catch(e) {
        const status=Number.isInteger(e.status)?e.status:503;
        if(!res.headersSent)json(res,{message:e.status?e.message:'本机联调服务暂不可用，请刷新。'},status);
      }
    };
  }
  async function close(){
    stopped=true;
    await Promise.all(servers.map(s=>new Promise(resolve=>{s.close(resolve);s.closeAllConnections();})));
    await tail;
    await core?.close();
  }
  try {
    for(const role of [...browserRoles,'rider']){
      keys[role]=randomBytes(32).toString('hex');
      const s=http.createServer({requestTimeout:5000,headersTimeout:5000},handler(role));
      await new Promise((resolve,reject)=>{s.once('error',reject);s.listen(base?base+servers.length:0,HOST,resolve);});
      servers.push(s);urls[role]='http://'+HOST+':'+s.address().port;
    }
    fs.mkdirSync(records,{recursive:true,mode:0o700});
    await switchTo(fs.existsSync(marker)?fs.readFileSync(marker,'utf8'):null);
    return {pilot:true,urls,close,run:(await snapshot('console')).run};
  } catch(e) {await close();throw e;}
}
module.exports={servePilot,basePort};
