'use strict';
const path = require('node:path');
const fs = require('node:fs');
const { DATA } = require('./room');
const { VEHICLE } = require('./simulation');
const APPID = 'wx5a2a75a6b09155e7';

function prepareMini(server, baseDir = DATA) {
  const dest = path.join(baseDir,'wechat-preview');
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(server.urls.rider)) throw Error('需要本机游客服务');
  fs.mkdirSync(path.join(dest,'pages/ride'),{recursive:true,mode:0o700});
  const save = (f, value) => fs.writeFileSync(path.join(dest,f),value,{mode:0o600});
  const json = (f, v)=>save(f,JSON.stringify(v,null,2)+'\n');
  // Allowlist standalone files. The regular mini-program and cloudfunctions
  // aren't copied, imported or modified, even when its checkout has an old id.
  for(const f of ['pages/ride/index.js','pages/ride/index.wxml','pages/ride/index.wxss','pages/ride/trace.js']) {
    save(f,fs.readFileSync(path.join(__dirname,'mini',f)));
  }
  const source = path.resolve(__dirname, '../../omo-mini-program');
  for(const f of ['car.png','oMo_logo.png']) save(f,fs.readFileSync(path.join(source,'pictures/dengdaiquche',f)));
  save('tripPricing.js',fs.readFileSync(path.join(source,'utils/tripPricing.js')));
  save('app.js','App({});\n');
  json('pages/ride/index.json',{usingComponents:{}});
  json('app.json',{pages:['pages/ride/index'],window:{navigationBarTitleText:'鸥眸景区共享车 · 本机演练',
    navigationBarBackgroundColor:'#ffffff',navigationBarTextStyle:'black',backgroundColor:'#f7f8fa'}});
  json('project.config.json',{appid:APPID,projectname:server.pilot?'omo-park-local-only':'omo-desktop-local-only',compileType:'miniprogram',
    description:'鸥眸 · 本机虚拟车（仅开发者工具）',miniprogramRoot:'./',
    setting:{urlCheck:false,es6:true,postcss:true,minified:false,uploadWithSourceMap:false}});
  // Ephemeral capability for this one local role. Invalid on service restart.
  save('local.js','module.exports = '+JSON.stringify({endpoint:server.urls.rider,vehicle:VEHICLE,
    appId:APPID,...(server.pilot ? {pilot:true} : {access:server.keys.rider})})+';\n');
  return dest;
}
module.exports={prepareMini,APPID};
