'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes, timingSafeEqual } = require('node:crypto');
const { Room, DATA } = require('./room');
const { adminRead } = require('./admin');
const { assert } = require('./simulation');
const HOST = '127.0.0.1';
const BASE = 64561;

function json(res, data, status = 200) {
  res.writeHead(status, { 'Content-Type':'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}
async function readBody(req) {
  assert(/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''),'只接受 JSON',415);
  const chunks = [];
  let n = 0;
  for await (const chunk of req) {
    n += chunk.length;
    assert(n <= 4096,'请求过大',413);
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString()); }
  catch { assert(false,'无效 JSON',400); }
}
function authenticated(req, key) {
  const actual=Buffer.from(req.headers['x-omo-local'] || '');
  return actual.length === key.length && timingSafeEqual(actual, Buffer.from(key));
}
const mime = {'.css':'text/css','.js':'text/javascript','.png':'image/png',
  '.svg':'image/svg+xml','.woff2':'font/woff2','.html':'text/html; charset=utf-8'};
function render(req, res, pathname, root, role, key, urls) {
  const index = pathname === '/';
  const file = index ? '/' + role + '.html' : pathname;
  assert(index || /^\/assets\/[a-z0-9._-]+$/i.test(file), '没有这个页面',404);
  const target=path.join(root,file);
  const type=mime[path.extname(file)];
  assert(type && fs.existsSync(target) && fs.lstatSync(target).isFile(),'请先构建本机页面',404);
  let content=fs.readFileSync(target);
  if (index) {
    const config = { key, role, admin:urls.admin };
    content=content.toString().replace('</head>', '<meta name="omo-local" content="' +
      Buffer.from(JSON.stringify(config)).toString('base64') + '"></head>');
  }
  res.writeHead(200, { 'Content-Type':type });
  res.end(content);
}
function view(sim, role) {
  const value = sim.snapshot();
  if (role !== 'console') {
    // Only the simulator operator sees ground truth and rejected raw data.
    const { point, meters, speed, battery } = value.last;
    value.vehicle = {id:value.vehicle.id, point, meters, speed, battery};
    delete value.raw;
    delete value.route;
    value.trace = sim.reportedTrace;
    if (role === 'rider') {
      delete value.events;
      delete value.link;
      delete value.faults;
    }
  }
  return value;
}

function handler(room, role, key, urls, webRoot) {
  return async (req,res) => {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'");
    try {
      const expected = HOST + ':' + req.socket.localPort;
      assert(req.headers.host === expected && req.socket.remoteAddress === HOST, '仅限本机',403);
      assert(req.url.startsWith('/') && !req.url.startsWith('//'), '路径无效',400);
      const url = new URL(req.url, 'http://' + expected);
      const route = url.pathname;
      assert(url.origin === urls[role],'不允许跨站请求',403);
      if(role!=='rider' && req.method === 'GET' && (route==='/' || route.startsWith('/assets/'))) {
        return render(req,res,route,webRoot,role,key,urls);
      }
      assert(authenticated(req,key),'不是本次演练窗口，请重新载入',403);
      if (role !== 'rider') assert(!req.headers.origin || req.headers.origin===urls[role],'来源不匹配',403);
      assert(['GET','POST'].includes(req.method),'方法不支持',405);
      const input = req.method==='POST' ? await readBody(req) : null;
      room.sync();
      const sim = room.sim;
      if (req.method==='GET') {
        if(route==='/sim/state') return json(res, view(sim,role));
        if(role==='admin' && route.startsWith('/api/admin/v1/')) {
          return json(res,{code:'OK',data:adminRead(sim,route.slice('/api/admin/v1'.length),url.searchParams)});
        }
        if(role==='console' && route==='/sim/records') return json(res,room.records());
      }
      if (req.method==='POST' && role!=='admin') {
        if(route==='/sim/action') {
          sim.action(role,input);
          return json(res,view(sim,role));
        }
        if(role==='console' && route==='/sim/reset') {
          room.reset(input);
          return json(res,view(room.sim,role));
        }
        if(role==='console' && route==='/sim/replay') return json(res,room.check(input));
      }
      assert(false,'本机演练不支持该操作',404);
    } catch (error) {
      const status = Number.isInteger(error.status) ? error.status : 500;
      if(!res.headersSent) json(res,{code:'LOCAL_ONLY',message:status===500?'本机服务暂不可用':error.message},status);
    }
  };
}

async function serve({ base=BASE, directory, webRoot=path.join(DATA,'web'), clock }={}) {
  assert(base===0 || (Number.isInteger(base) && base>=1024 && base<=65533),'端口无效',400);
  const room=new Room(directory,clock);
  const keys={}, urls={}, servers=[];
  let timer;
  async function close() {
    clearInterval(timer);
    await Promise.all(servers.map(server=>new Promise(resolve=>{
      server.close(resolve);
      server.closeAllConnections();
    })));
    room.save();
  }
  try {
    for(const role of ['console','admin','rider']) {
      keys[role]=randomBytes(24).toString('hex');
      const server=http.createServer({ requestTimeout:5000,headersTimeout:5000 },
        handler(room,role,keys[role],urls,webRoot));
      await new Promise((resolve,reject)=>{
        server.once('error',reject);
        server.listen(base?base+servers.length:0,HOST,resolve);
      });
      urls[role]='http://'+HOST+':'+server.address().port;
      servers.push(server);
    }
    timer=setInterval(()=>room.sync(),100);
    return { room,keys,urls,close };
  } catch (err) { await close(); throw err; }
}

module.exports = { serve, view, HOST, BASE, render, json, authenticated, readBody };
