'use strict';
// Optional full desktop acceptance. Dedicated simulator, developer preview,
// local roles and temporary Edge profile. The operator's running scene is never used.
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {buildWeb}=require('../build-web');
const {serve}=require('../server');
const {DATA}=require('../room');
const {prepareMini}=require('../prepare-mini');
const {createClients,until}=require('./clients');
const {samples}=require('./helpers');
const {trip}=require('./journey');
const {parking,faults,resetAndReplay}=require('./scenarios');
const {endpoint,switchRoute,runningClock,exactClock}=require('./route-scenarios');
const {scanAndCancel}=require('./scan');

const root=path.join(DATA,'verification');
const cliPath='/Applications/wechatwebdevtools.app/Contents/MacOS/cli';
async function verify() {
  const dir=path.join(root,'node_modules/miniprogram-automator');
  assert.ok(fs.existsSync(dir),'需先按桌面模拟器文档配置微信开发者工具的本地测试依赖。');
  const automator=require(dir);
  const webRoot=path.join(root,'web');
  await buildWeb(webRoot);
  const s=await serve({base:0,directory:path.join(root,'records'),webRoot});
  const exceptions=[];
  const summary={verified:false,started:new Date().toISOString(),runs:[],maxObservedMs:0};
  const report=path.join(root,'report-'+s.room.sim.seed.run+'.json');
  let wx,projectPath;
  try {
    projectPath=prepareMini(s,root);
    wx=await automator.launch({projectPath,cliPath,timeout:45000,trustProject:true});
    wx.on('exception',()=>exceptions.push('微信预览运行异常'));
    // The DevTools socket can become ready before its first webview has
    // registered a page. Retry only that startup race, never a business action.
    const page=await until(async()=>{
      try {return await wx.currentPage();}
      catch(e) {
        if(/getPageMetaByWebviewId|rawPath/.test(e.message))return null;
        throw e;
      }
    }, p=>p?.path==='pages/ride/index', '开发者工具加载独立预览',15000);
    const qrOnly=process.argv.includes('--qr');
    const batches=qrOnly ? [['K', c=>scanAndCancel(c,wx,dir),'lake']] : [
      ['ABCDE',async c=>{
        for(const item of samples)await trip(c,item);
        await parking(c);await faults(c);
      },'lake'],
      ['F',c=>endpoint(c,'road'),'lake'],
      ['G',c=>endpoint(c,'direct'),'lake'],
      ['HI',async c=>{await switchRoute(c);await runningClock(c);},'tianma'],
      ['J',exactClock,'lake']
    ];
    for(const [label,commands,nextSite] of batches) {
      const run=s.room.sim.seed.run;
      await until(()=>page.data(),d=>d.scene===run&&d.ready&&!d.offline&&!d.orderNo,'专用测试场景 '+label,12000);
      const folder=path.join(root,run);
      const c=await createClients({wx,run,folder,urls:s.urls});
      try {
        if(label==='ABCDE'){
          for(const p of [c.ctl,c.ops]){
            for(const [width,height] of [[1280,720],[1440,900]]) {
              await c.size(p,width,height);
              await c.snap(p,(p===c.ctl?'console':'admin')+'-'+width);
            }
          }
        }
        await commands(c);
        const maximum=Math.max(...c.samples.map(x=>x.observedAfterMs));
        summary.maxObservedMs=Math.max(summary.maxObservedMs,maximum);
        assert.ok(maximum<=2000,'状态刷新超过 2 秒');
        assert.deepEqual(exceptions,[]);
        assert.deepEqual(c.failures,[]);
        const record=s.room.sim.archive();
        assert.equal(record.orders.length,label.length);
        if(qrOnly){
          assert.equal(record.orders[0].phase,'cancelled');
          assert.equal(record.orders[0].settlement,null);
        }else assert.ok(record.orders.every(t=>t.phase==='completed'&&t.settlement.paid===0));
        const next=await resetAndReplay(c,run,nextSite);
        assert.equal(s.room.sim.seed.run,next);
        assert.equal(s.room.sim.orders.length,0);
        summary.runs.push({label,run,edge:c.ctl.context().browser().version(),observations:c.samples.length,
          maximum,actions:record.history.length,events:record.events.length,digest:record.digest,
          orders:record.orders.map(t=>({id:t.id,phase:t.phase,...t.settlement})),replay:true});
      } catch(e){
        await Promise.allSettled([c.snap(c.ctl,'failure-control'),c.snap(c.ops,'failure-admin'),c.wxSnap('failure-mini')]);
        throw e;
      } finally {await c.close();}
    }
    summary.verified=true;
    console.log((qrOnly?'控制台二维码解码、模拟扫码取车与取消通过':'本机三端 A 至 J 全部通过')+'，最长状态观察等待 '+summary.maxObservedMs+' ms');
  } finally {
    if(wx)await wx.disconnect().catch(()=>{});
    if(wx && projectPath===path.join(root,'wechat-preview')){
      try{execFileSync(cliPath,['close','--project',projectPath],{stdio:'ignore',timeout:12000});}
      catch{console.warn('请关闭本轮自动化的独立微信预览窗口。');}
    }
    await s.close();
    summary.finished=new Date().toISOString();
    fs.writeFileSync(report,JSON.stringify(summary,null,2)+'\n',{mode:0o600});
    console.log('本机验收记录 '+report);
  }
}
verify().catch(e=>{
  console.error(String(e.stack||e.message).replace(/[0-9a-f]{24,}/gi,'[已隐藏]').replace(/https?:\/\/\S+/g,'[本机地址]').slice(0,850));
  process.exitCode=1;
});
