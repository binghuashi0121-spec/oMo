'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {candidate,root}=require('./candidate.cjs');
const api=path.join(root,'omo-admin-api');
const ts=require(path.join(api,'node_modules/typescript'));
const pkg=require(path.join(api,'package.json'));
const prefix='omo-admin-api/src/park/';
const modules=['event-leases','event-worker','park.module','park.service','runtime','sessions',
  'simulation-feed','simulation-store','trip'];
const libs=['@nestjs/common','@nestjs/core','@nestjs/platform-express','reflect-metadata','rxjs'];
const pricing='omo-mini-program/utils/tripPricing.js';
const files={};
function read(file) {
  const full=path.join(root,file);
  assert(fs.realpathSync(full)===full && fs.lstatSync(full).isFile());
  return fs.readFileSync(full,'utf8');
}
for(const name of modules) {
  const input=prefix+name+'.ts';
  const {outputText,diagnostics}=ts.transpileModule(read(input),{fileName:input,reportDiagnostics:true,
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,
      experimentalDecorators:true,emitDecoratorMetadata:true,removeComments:true}});
  assert.equal(diagnostics.length,0);
  files[prefix+name+'.js']=outputText;
}
files[pricing]=read(pricing);
const permitted=new Set([...libs,'node:crypto','../../../'+pricing,...modules.map(n=>'./'+n)]);
for(const file of Object.values(files)){
  for(const match of file.matchAll(/\brequire\((.*?)\)/g)){
    assert(/^['"][^'"]+['"]$/.test(match[1])&&permitted.has(match[1].slice(1,-1)));
  }
  if(/process\.env|['"/]\.env\b|node:sqlite|park-pilot|desktop-simulator|AppModule/.test(file))
    throw Error('候选入口包含不允许的依赖');
}
files['package.json']=JSON.stringify({name:'omo-park-service',private:true,main:prefix+'runtime.js',
  engines:pkg.engines,dependencies:Object.fromEntries(libs.map(lib=>[lib,pkg.dependencies[lib]]))},null,2)+'\n';
const dir=candidate('park',files);
// Only the build check uses the existing Mac dependencies. No npm install or cloud client.
execFileSync(process.execPath,['-e',"if(typeof require('.').startParkServer!=='function')process.exit(1)"],
  {cwd:dir,env:{NODE_PATH:path.join(api,'node_modules')}});
console.log('独立服务白名单构建、摘要与入口加载通过，未接入云端',dir);
