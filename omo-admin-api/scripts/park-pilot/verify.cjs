'use strict';
// Dedicated verification project, isolated Edge test profile and disposable
// scene databases. No access to another project, browser profile or user scene.
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {setTimeout:wait}=require('node:timers/promises');
const {servePilot}=require('./desktop.cjs');
const desk='../../../scripts/desktop-simulator/';
const {prepareMini}=require(desk+'prepare-mini');
const {buildWeb}=require(desk+'build-web');
const {createClients,until}=require(desk+'test/clients');
const {samples}=require(desk+'test/helpers');
const {trip}=require(desk+'test/journey');
const cliPath='/Applications/wechatwebdevtools.app/Contents/MacOS/cli';
const workspace=path.resolve(__dirname,'../../../.local-workspace');
const root=path.join(workspace,'park-verification');
const automator=require(path.join(workspace,'desktop-simulator/verification/node_modules/miniprogram-automator'));

async function verify(){
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  const folder=fs.mkdtempSync(path.join(root,'attempt-'));
  const recoveryOnly=process.argv.includes('--recovery');
  const summary={scope:recoveryOnly?'recovery':'all',passed:false,started:new Date().toISOString(),tests:[]};
  const ok=name=>{summary.tests.push(name);console.log('通过',name);};
  let wx,projectPath,service,c;
  const errors=[];
  try{
    await buildWeb(path.join(folder,'web'));
    service=await servePilot({base:0,root:folder});
    projectPath=prepareMini(service,root);
    wx=await automator.launch({projectPath,cliPath,timeout:45000,trustProject:true});
    wx.on('exception',()=>errors.push('开发者工具运行异常'));
    const page=await until(async()=>{
      try {
        const p=await wx.currentPage();
        if(p?.path && p.path!=='pages/ride/index')throw Error('开发者工具未加载本轮独立项目，停止操作。');
        return p;
      }catch(e){
        if(/getPageMetaByWebviewId|rawPath/.test(e.message))return null;
        throw e;
      }
    },p=>p?.path==='pages/ride/index','加载开发者工具',25000);
    await until(()=>page.data(),d=>d.ready&&d.scene===service.run,'本机预览加入',10000);
    c=await createClients({wx,folder,urls:service.urls,run:service.run});
    const {ctl,ops,press,admin,tap,checkText,content,runStep,snap,wxSnap}=c;
    const ready=(cond,label)=>until(()=>page.data(),d=>!d.working&&cond(d),label,9000);
    const sync=async(label)=>{await ctl.locator('#step:enabled').waitFor({timeout:6000});
      assert.equal(await ctl.locator('.sim-alert').count(),0,label);};
    const act=async id=>{await press(id);await sync(id);};
    const nextScene=async()=>{
      const prev=await page.data();
      const old=prev.scene;
      if(prev.phase==='completed')await checkText(ctl,'phase','已完成');
      await act('new-scene');
      const d=await ready(x=>x.scene!==old&&!x.phase&&x.available&&!x.offline,'新场景');
      await ctl.getByText('场景 '+d.scene,{exact:false}).waitFor();
      await ops.getByText('场景 '+d.scene,{exact:false}).waitFor();
    };
    const board=async()=>{
      await tap('fill');await ready(x=>!!x.typed,'车号');
      await tap('reserve');await ready(x=>x.phase==='waiting','取车');
      await tap('start');const d=await ready(x=>x.phase==='active','上车');
      await checkText(ctl,'phase','用车中');
      return d.orderNo;
    };
    const link=async on=>{
      if(!on)await checkText(ctl,'phase','还车待核查');
      await press('faults');
      await press('fault-offline');
      await until(()=>ctl.locator('#fault-offline').getAttribute('aria-pressed'),v=>v===String(on),'离线开关');
      await ctl.getByRole('button',{name:'关闭窗口'}).click();
      await ready(d=>on?d.canRequestReturn:!d.blocked,'通信状态');
    };
    const finish=async()=>{
      await ready(d=>d.canEnd,'可还车');
      await tap('ask-end');await ready(d=>d.confirm,'确认报价');await tap('end');
    };
    assert.equal(await ctl.locator('#clock,.rates').count(),0);
    await c.size(ctl,1280,780);await c.size(ops,1280,780);
    await snap(ctl,'controls');
    if(!recoveryOnly){
      await trip(c,samples[1],{pilot:true,checkPaused:async()=>{
        const initial=await ready(d=>d.phase==='active','暂停等待');
        await wait(30000);
        const again=await ready(d=>!d.offline,'暂停后回读');
        assert.deepEqual(again.detail,initial.detail);
        assert.equal(again.elapsed,initial.elapsed);
        await checkText(ctl,'elapsed',initial.elapsed);
        for(const app of [ctl,ops])await checkText(app,'total','¥'+initial.detail.total);
        ok('等待 30 个现实秒，三端模拟时间与费用不变');
      }});
      ok('正常行程 · 三端同单、临停、费用与财务只读核对');
      await nextScene();await act('race');
      await tap('fill');await ready(d=>!!d.typed,'争车填写车号');await tap('reserve');
      await until(()=>content(ctl,'lab-state'),v=>v.includes('已取到车'),'争车与越权检查');
      await ready(d=>d.phase==='waiting'||d.hidden,'唯一占用');
      await checkText(ops,'phase','待上车');
      ok('两人争车与未占用者隐私');
      await nextScene();const gapOrder=await board();
      await act('drive');await runStep(30);const start=await ready(d=>d.detail.duration==='00:00:30','最后里程');
      await link(true);await runStep(60);
      const gap=await ready(d=>d.detail.duration==='00:01:30','失联计时');
      assert.equal(gap.detail.km,start.detail.km);
      await tap('offline-end');await ready(d=>d.phase==='return_pending','离线受理');
      await link(false);await ready(d=>d.uncertain&&!d.canEnd,'不明里程转核查');
      await admin('tab-evidence');await checkText(ops,'audit-id',gapOrder);
      await checkText(ops,'audit-delta','0.005 km');
      await snap(ops,'gap-evidence');await wxSnap('gap-rider');
      await c.size(ops,820,940);await snap(ops,'audit-820');await c.size(ops,1280,780);
      await ops.reload();await admin('tab-evidence');await checkText(ops,'audit-delta','0.005 km');
      await admin('tab-map');ok('失联期间冻结里程，恢复后 5 米差额保留待核查');
      await nextScene();
    }
    const parked=await board();
    await tap('parking');await ready(d=>d.phase==='parked','临停');
    await checkText(ctl,'phase','临时停车');await runStep(360);
    await link(true);await tap('offline-end');
    const held=await ready(d=>d.phase==='return_pending','临停期间受理');
    await checkText(ctl,'phase','还车待核查');
    await runStep(900);
    const later=await ready(d=>d.elapsed==='00:21:00','推进十五分钟');
    assert.deepEqual(later.detail,held.detail);
    await admin('tab-evidence');await checkText(ops,'audit-id',parked);
    const cutoff=await content(ops,'audit-cutoff');
    assert.notEqual(cutoff,'—');
    await snap(ops,'held-before-restart');
    await act('restart');await checkText(ctl,'restart-count','本机后端已重启 1 次');
    await ops.reload();await admin('tab-evidence');await checkText(ops,'audit-cutoff',cutoff);
    await snap(ops,'held-after-restart');
    await admin('tab-map');
    await link(false);await finish();
    const settled=await ready(d=>d.phase==='completed','确认原价');
    assert.equal(settled.orderNo,parked);assert.equal(settled.detail.total,held.detail.total);
    await checkText(ops,'availability','可租用');
    ok('离线申请停费、恢复后安全结算');
    ok('后端重启恢复原单、停费时间与临停');
    for(const fault of ['before','after']){
      await nextScene();const id=await board();
      await ctl.locator('#network').selectOption(fault);
      await until(()=>content(ctl,'lab-state'),v=>v.includes(fault==='before'?'无法送达':'丢弃回执'),'网络模拟');
      await finish();await ready(d=>d.offline&&!d.reviewed&&d.phase==='active','游客未获回执');
      await checkText(ops,'phase',fault==='before'?'用车中':'已完成');
      await ctl.locator('#reconnect:enabled').waitFor();
      await wxSnap(fault+'-unknown');
      await act('reconnect');
      await ready(d=>!d.offline&&d.orderNo===id&&d.phase===(fault==='before'?'active':'completed'),'查询原单');
      if(fault==='before'){await finish();await ready(d=>d.phase==='completed','再次申请');}
      ok(fault==='before'?'还车请求未送达，恢复后重新申请':'受理后回执丢失，恢复后读取原结算');
    }
    assert.deepEqual(errors,[]);assert.deepEqual(c.failures,[]);
    summary.observations=c.samples;
    summary.recovery={cutoff,held:held.detail,settled:settled.detail};
    summary.edge=ctl.context().browser().version();summary.passed=true;
  }catch(e){
    if(c)await Promise.allSettled([c.snap(c.ctl,'failed-control'),c.snap(c.ops,'failed-web'),c.wxSnap('failed-mini')]);
    throw e;
  }finally{
    if(c)await c.close();
    if(wx)await wx.disconnect().catch(()=>{});
    if(wx&&projectPath===path.join(root,'wechat-preview')){
      try{execFileSync(cliPath,['close','--project',projectPath],{stdio:'ignore',timeout:12000});}
      catch{console.warn('自动化独立预览窗口未确认关闭。');}
    }
    if(service)await service.close();
    summary.finished=new Date().toISOString();
    fs.writeFileSync(path.join(folder,'result.json'),JSON.stringify(summary,null,2),{mode:0o600});
    console.log('本机自动化记录',folder);
  }
}
verify().catch(e=>{
  console.error(String(e.stack||e.message).replace(/[a-zA-Z0-9_-]{24,}/g,'[隐藏]').replace(/https?:\/\/\S+/g,'[本机地址]').slice(0,850));
  process.exitCode=1;
});
