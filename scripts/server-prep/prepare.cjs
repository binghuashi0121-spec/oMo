'use strict';
// Deterministic, offline assembly only. No Docker daemon, network, SSH, DNS,
// login, live application, site backup, or private config is required.
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {candidate,root}=require('./candidate.cjs');
const yaml=require('../../omo-admin-api/node_modules/js-yaml');
const src=path.join(root,'deploy/lighthouse-health');
const names=['.dockerignore','Dockerfile','health.cjs','compose.template.yaml','api-test.conf.template'];

function validate(files){
  const spec=yaml.load(files['compose.template.yaml']);
  assert.deepEqual(Object.keys(spec.services),['health']);
  const h=spec.services.health;
  assert.deepEqual(h.ports,['127.0.0.1:18100:8080']);
  assert.deepEqual(h.networks,['probe']);
  assert.deepEqual(spec.networks,{probe:{internal:true}});
  assert.equal(h.read_only,true);
  assert.equal(h.user,'1000:1000');
  assert.equal(h.pull_policy,'never');
  assert.equal(h.restart,'unless-stopped');
  assert.deepEqual(h.cap_drop,['ALL']);
  assert.deepEqual(h.security_opt,['no-new-privileges:true']);
  assert(h.pids_limit<=32 && h.cpus<=0.25 && h.mem_limit==='128m');
  assert.equal(h.logging?.options?.['max-size'],'5m');
  for(const k of ['privileged','network_mode','volumes','env_file','environment','cap_add','build',
    'devices','secrets','extra_hosts','pid','ipc','entrypoint','command']) assert(!Object.hasOwn(h,k),k);
  assert.equal(files['.dockerignore'].trim(),'**\n!Dockerfile\n!health.cjs');
  assert.match(files.Dockerfile,/\nUSER 1000:1000\n/);
  const nginx=files['api-test.conf.template'].replace(/#.*$/gm,'');
  assert.match(nginx,/server_name api-test\.example\.invalid;/);
  assert.match(nginx,/location = \/healthz\s*\{\s*deny all;/);
  assert.match(nginx,/proxy_pass http:\/\/127\.0\.0\.1:18100\/healthz;/);
  assert.match(nginx,/location \/ \{ return 404; \}/);
  assert.equal((nginx.match(/\bproxy_pass\s/g)||[]).length,1);
  assert.equal((nginx.match(/\blisten\s/g)||[]).length,1);
  assert.match(nginx,/listen 443 ssl;/);
  assert.doesNotMatch(nginx,/default_server|\b(?:allow|root|alias|include)\s|\/var\/www/);
}
async function prepare(release){
  const files={};
  for(const name of names){
    const file=path.join(src,name);
    assert(fs.lstatSync(file).isFile());
    files[name]=fs.readFileSync(file,'utf8');
  }
  assert.equal(files['health.cjs'].split("const release='probe-1';").length,2);
  files['health.cjs']=files['health.cjs'].replace("const release='probe-1';","const release='"+release+"';");
  validate(files);
  const folder=candidate('probe',files);
  const server=require(path.join(folder,'health.cjs')).createProbe();
  await new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok));
  try{
    const call=(p,method='GET')=>fetch('http://127.0.0.1:'+server.address().port+p,
      {method,redirect:'error',signal:AbortSignal.timeout(3000)});
    const res=await call('/healthz');
    assert.equal(res.status,200);
    assert.deepEqual(await res.json(),{ok:true,release});
    assert.equal((await call('/healthz','HEAD')).status,200);
    assert.equal((await call('/healthz','POST')).status,405);
    assert.equal((await call('/park/v1/vehicles')).status,404);
  }finally{
    await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
  }
  console.log(release,'健康检查回环、模板与 SHA-256 校验通过，仅离线生成',folder);
}
prepare('probe-1').then(()=>prepare('probe-2')).catch(()=>{
  console.error('候选目录校验失败，未上传或部署。');process.exitCode=1;
});
