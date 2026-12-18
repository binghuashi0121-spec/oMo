'use strict';
// Standalone readiness probe. No application dependencies, credentials or routes.
const http=require('node:http');
const release='probe-1';
function createProbe(){
  const server=http.createServer({maxHeaderSize:4096,headersTimeout:4000,requestTimeout:5000,
    keepAliveTimeout:2000},(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    if(req.url!=='/healthz')return res.writeHead(404).end();
    if(!['GET','HEAD'].includes(req.method))return res.writeHead(405,{Allow:'GET, HEAD'}).end();
    if(req.headers['transfer-encoding']||Number(req.headers['content-length']||0)!==0)
      return res.writeHead(400,{Connection:'close'}).end();
    res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'});
    res.end(JSON.stringify({ok:true,release}));
  });
  server.maxConnections=32;
  return server;
}
if(require.main===module){
  const server=createProbe();
  // The image has its own network namespace. The Mac rehearsal only uses
  // an OS-assigned loopback port and never claims a deployment port.
  const container=process.argv[2]==='--container'&&require('node:fs').existsSync('/.dockerenv');
  if(process.argv[2]==='--container'&&!container)throw Error('container required');
  server.listen(container?8080:0,container?'0.0.0.0':'127.0.0.1',()=>{
    if(process.send)process.send({port:server.address().port});
  });
  process.once('SIGTERM',()=>server.close(()=>process.exit(0)));
}
module.exports={createProbe};
