'use strict';

// Test-only UI drivers. These operate on the simulator's isolated WeChat
// project and a new, temporary Microsoft Edge profile. Never connect to a
// signed-in browser or use a production application as a fixture.
const { fromWeb } = require('../build-web');
const { VEHICLE } = require('../simulation');
const { setTimeout: wait } = require('node:timers/promises');
const { performance } = require('node:perf_hooks');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

async function until(read, check, label, limit=5000) {
  const at=performance.now();
  do {
    const value=await read();
    if(check(value))return value;
    await wait(60);
  } while(performance.now()-at < limit);
  throw Error('等待超时 · '+label);
}

async function createClients({urls,run,folder,wx}) {
  for (const url of Object.values(urls)) assert.match(url,/^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(run,/^(?:[0-9a-f]{12}|[0-9a-f]{16})$/);
  fs.mkdirSync(folder,{recursive:true,mode:0o700});
  const browser=await fromWeb('playwright').chromium.launch({channel:'msedge',headless:true});
  const allowed=new Set([urls.console,urls.admin]);
  const failures=[], samples=[];
  const type=browser.version();
  const snap = (page,name)=>page.screenshot({path:path.join(folder,name+'.png'),fullPage:true});
  const click=(page,id)=>page.locator('#'+id).click();
  const content=(page,id)=>page.locator('#'+id).innerText();
  const checkText=(page,id,expected,limit)=>until(()=>content(page,id),s=>s===expected,id+' '+expected,limit);
  const size=async(page,width,height)=>{
    await page.setViewportSize({width,height});
    const viewport=await page.locator('body').boundingBox();
    assert.ok(viewport.width<=width+.5,'页面超出视口');
    assert.ok(await page.locator('html').evaluate(el=>el.scrollWidth<=el.clientWidth),'页面存在横向溢出');
  };
  try {
    const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',timezoneId:'Asia/Shanghai',serviceWorkers:'block',reducedMotion:'reduce'});
    await context.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(allowed.has(url.origin))return route.continue();
      failures.push('非本机请求');return route.abort();
    });
    const make=async url=>{
      const page=await context.newPage();
      page.setDefaultTimeout(4200);
      page.on('pageerror',e=>failures.push('界面错误 '+e.message.slice(0,120)));
      page.on('console',e=>{if(e.type()==='error')failures.push('浏览器报错 '+e.text().slice(0,120));});
      await page.goto(url);
      await page.locator('.desk').waitFor();
      assert.ok((await page.locator('body').innerText()).includes(run),'场景不一致，停止界面测试');
      return page;
    };
    const [ctl,ops]=await Promise.all([make(urls.console),make(urls.admin)]);
    const press=id=>click(ctl,id);
    const admin=id=>click(ops,id);
    const runStep=async seconds=>{
      const start=await content(ctl,'elapsed');
      const elapsed=start.split(':').reduce((a,x)=>a*60+Number(x),0);
      const target=elapsed+seconds;
      const time=[Math.floor(target/3600),Math.floor(target/60)%60,target%60].map(n=>String(n).padStart(2,'0')).join(':');
      await ctl.locator('#step-seconds').fill(String(seconds));await press('step');
      await checkText(ctl,'elapsed',time);
      assert.equal(await ctl.locator('.sim-alert').count(),0);
    };
    const save=(label,extra={})=>fs.writeFileSync(path.join(folder,label+'.json'),
      JSON.stringify({run,edge:type,at:new Date().toISOString(),observations:samples,failures,...extra},null,2)+'\n',{mode:0o600});
    const result={ctl,ops,admin,press,runStep,checkText,content,save,size,failures,samples,snap,close:()=>browser.close()};
    if(!wx)return result;
    const page=await wx.currentPage();
    assert.equal(page?.path,'pages/ride/index');
    const data=async()=>{
      const raw=await page.data();
      assert.equal(raw.vehicle,VEHICLE);
      assert.equal(raw.scene,run);
      if(raw.orderNo)assert.ok(raw.orderNo.startsWith('OMSIM'+run.toUpperCase()+'-'));
      if(raw.offline||raw.error)throw Error('微信预览 '+raw.error);
      return raw;
    };
    const observed=await data();
    assert.ok(observed.ready&&observed.scene===run,'微信预览未连接本次本地测试');
    const wxWait=(fn,label,limit)=>until(data,d=>!d.working&&fn(d),'微信 '+label,limit);
    const tap=async id=>{
      const element=await page.$('#'+id);
      assert.ok(element,'缺少小程序控件 '+id);
      await element.tap();
    };
    const wxText=async id=>(await page.$('#'+id))?.text();
    const wxSnap=name=>wx.screenshot({path:path.join(folder,name+'.png')});
    const observe=async (name,phase,caption,match=()=>true)=>{
      const at=performance.now();
      const [raw]=await Promise.all([
        wxWait(d=>d.phase===phase && match(d),name),
        ...[ctl,ops].map(p=>checkText(p,'phase',caption))
      ]);
      const order=raw.orderNo;
      assert.equal(await wxText('order-number'),order);
      for(const p of [ctl,ops])assert.equal(await content(p,'order-number'),order);
      const delay=Math.round(performance.now()-at);
      samples.push({name,phase,order,duration:raw.detail?.duration,meters:raw.detail?.km,battery:raw.battery,observedAfterMs:delay});
      console.log(name,phase,order,raw.detail?.duration||'',raw.detail?.km||'',delay+'ms');
      return raw;
    };
    const syncAfterError=()=>until(()=>page.data('error'),v=>!v,'清除已处理提示');
    const currentError=()=>page.data('error');
    return {...result,data,tap,wxText,wxWait,wxSnap,observe,syncAfterError,currentError};
  } catch(e) {await browser.close();throw e;}
}
module.exports={createClients,until};
