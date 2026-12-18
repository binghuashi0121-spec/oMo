'use strict';
const assert=require('node:assert/strict');
const {setTimeout:wait}=require('node:timers/promises');
const {until}=require('./clients');
const {VEHICLE,FAULTS}=require('../simulation');

async function board(c,label,profile='smooth') {
  const d=await c.data();
  if(d.phase==='completed'&&!d.dismissed){
    await c.tap('again');
    await c.wxWait(v=>v.dismissed,'返回用车页');
  }
  await c.tap('fill');await c.wxWait(v=>v.typed===VEHICLE,'填写模拟车号');
  await c.tap('reserve');
  await c.observe(label+' 取车','waiting','待上车');
  await c.tap('start');
  const start=await c.observe(label+' 上车','active','用车中');
  await c.press('profile-'+profile);
  await until(()=>c.ctl.locator('#profile-'+profile).getAttribute('aria-pressed'),x=>x==='true','选择变速方式');
  return start.orderNo;
}
async function finish(c,label) {
  await c.wxWait(d=>d.canEnd,'允许还车');
  await c.tap('ask-end');await c.wxWait(d=>d.confirm,'二次确认');
  await c.tap('end');
  const d=await c.observe(label+' 还车','completed','已完成');
  await c.checkText(c.ops,'availability','可租用');
  await c.checkText(c.ops,'total','¥'+d.detail.total);
  assert.equal(d.detail.paid,'0.00');
  return d;
}
async function toggle(c,key,on) {
  const {ctl,press}=c;
  await press('faults');
  const id='fault-'+key;
  const button=ctl.locator('#'+id);
  assert.equal(await button.getAttribute('aria-pressed'),String(!on));
  await press(id);
  await until(()=>button.getAttribute('aria-pressed'),v=>v===String(on),key);
  const stats=await c.content(ctl,'link');
  await ctl.getByRole('button',{name:'关闭窗口'}).click();
  return stats;
}

async function parking(c) {
  const {ctl,ops,wxWait,tap,observe,runStep,press,checkText,wxSnap,snap}=c;
  const id=await board(c,'C');
  await press('drive');await runStep(12);
  await wxWait(d=>d.speed==='12.0'&&d.detail.km==='0.035','加速后行驶 35 米');
  await tap('parking');
  await observe('C 减速','stopping','等待停稳');
  assert.equal(await ctl.locator('#speed-setting').inputValue(),'0');
  assert.equal(await ctl.locator('#mode-direct').isDisabled(),true);
  await runStep(2);
  const slowing=await wxWait(d=>d.speed==='4.0','减速到 4 km/h');
  assert.equal(slowing.detail.count,0);
  assert.equal(slowing.canEnd,false);
  await wxSnap('C-stopping');
  await runStep(1);
  const parked=await observe('C 停稳后开始计时','parked','临时停车');
  assert.equal(parked.detail.km,'0.040');
  assert.equal(parked.detail.current,'00:00:00');
  await runStep(299);
  const before=await wxWait(v=>v.detail.current==='00:04:59','临停 4 分 59 秒');
  const read=()=>Promise.all([c.content(ctl,'elapsed'),c.content(ops,'trip-km'),c.content(ops,'parking-duration'),c.content(ops,'total')]);
  await checkText(ops,'parking-duration','1 次 · 00:04:59');
  const frozen=await read();
  await snap(ctl,'C-frozen');
  console.log('暂停 30 秒现实时间，核实自然等待不计费');
  const start=performance.now();
  await wait(30000);
  await ops.reload();
  await checkText(ops,'parking-duration','1 次 · 00:04:59');
  const waited=Math.round(performance.now()-start);
  assert.deepEqual((await c.data()).detail,before.detail);
  assert.deepEqual(await read(),frozen);
  await press('jump-1');
  await wxWait(v=>v.detail.current==='00:05:00','临停 5 分钟');
  await tap('parking');
  const resumed=await observe('C 结束 5 分钟临停','active','用车中');
  assert.equal(resumed.detail.extra,'0.00');
  assert.equal(resumed.speed,'0.0');
  const ended=await finish(c,'C');
  assert.equal(ended.orderNo,id);
  assert.equal(ended.detail.extra,'0.00');
  await wxSnap('C-end');
  c.save('C-results',{waitedMs:waited,elapsedWhilePaused:frozen,client:ended.detail});
  console.log('C 冻结通过',waited+'ms',frozen,ended.detail.extra);

  await parkingOver(c);
}
async function parkingOver(c,continued=false){
  const {ops,wxWait,tap,observe,press,checkText,wxSnap}=c;
  if(!continued)await board(c,'D');
  await tap('parking');await observe('D 原地临停','parked','临时停车');
  await press('jump-300');await press('jump-1');
  await wxWait(v=>v.detail.current==='00:05:01','临停 5 分 1 秒');
  await tap('parking');
  await observe('D 结束临停','active','用车中');
  await checkText(ops,'fee-parking','¥8.00');
  const last=await finish(c,'D');
  assert.equal(last.detail.extra,'8.00');
  await wxSnap('D-end');
  c.save('D-results',{client:last.detail});
}

module.exports={board,finish,toggle,parking,parkingOver};

async function faults(c) {
  const {press,runStep,ctl,ops,tap,wxSnap,snap,wxWait,checkText,observe}=c;
  const id=await board(c,'E','instant');
  const observed=[];
  for(const key of ['offline','fault','drift','jump']){
    await press('drive');await runStep(6);
    const before=await wxWait(v=>v.speed==='12.0','行驶中');
    await toggle(c,key,true);
    await ops.locator('.op-signal').getByText(FAULTS[key],{exact:true}).first().waitFor();
    await runStep(8);
    const unsafe=await wxWait(v=>!!v.blocked&&v.detail.duration!==before.detail.duration,FAULTS[key]);
    assert.equal(unsafe.canEnd,false);
    assert.equal(unsafe.orderNo,id);
    assert.equal(unsafe.detail.km,before.detail.km);
    await tap('parking');
    const notYet=await observe('E '+FAULTS[key]+' 等待确认','stopping','等待停稳');
    assert.equal(notYet.detail.count,observed.length);
    assert.ok(await ctl.locator('#drive').isDisabled());
    if(key==='offline'||key==='jump'){
      await Promise.all([snap(ops,'E-'+key),wxSnap('E-'+key+'-wx')]);
    }
    const counts=await toggle(c,key,false);
    const acknowledged=await observe('E '+FAULTS[key]+' 恢复','parked','临时停车');
    assert.equal(acknowledged.detail.count,observed.length+1);
    assert.equal(acknowledged.detail.km,before.detail.km);
    await tap('parking');
    await observe('E 解除临停','active','用车中',v=>v.speed==='0.0');
    observed.push({key,counts,blocked:unsafe.blocked,distance:unsafe.detail.km});
  }
  await press('drive');await runStep(6);
  await toggle(c,'low',true);
  await wxWait(v=>v.low&&v.canEnd,'低电量已保护停车');
  assert.ok(await ctl.locator('#drive').isDisabled());
  await checkText(ops,'availability','低电量');
  await toggle(c,'low',false);observed.push({key:'low',stop:true});
  await press('drive');await runStep(6);
  await toggle(c,'delay',true);
  await toggle(c,'duplicate',true);
  await wxWait(v=>v.delayed,'通信延迟开始');
  await tap('parking');
  await observe('E 临停确认延迟','stopping','等待停稳');
  await runStep(4);
  const delayed=await wxWait(v=>v.detail.duration.endsWith(':12'),'未到延迟时间');
  assert.equal(delayed.phase,'stopping');
  assert.equal(delayed.detail.count,4);
  await press('jump-1');
  const parked=await observe('E 延迟到达','parked','临时停车');
  assert.equal(parked.detail.count,5);
  assert.equal(parked.detail.current,'00:00:00');
  await tap('parking');
  const resumed=await observe('E 解除临停','active','用车中');
  assert.equal(resumed.canEnd,false);
  const counts=await toggle(c,'duplicate',false);
  assert.match(counts,/去重\s+[1-9]/);
  await toggle(c,'delay',false);
  await runStep(6);
  observed.push({key:'delay',ackSeconds:5},{key:'duplicate',counts});
  const ended=await finish(c,'E');
  assert.equal(ended.orderNo,id);
  assert.equal(ended.detail.count,5);
  assert.equal(ended.detail.km,'0.120');
  assert.equal(ended.detail.extra,'0.00');
  await snap(ops,'E-operations');
  await press('records');await press('replay');
  await ctl.getByText('复算一致').waitFor();
  await snap(ctl,'E-replay');
  await ctl.getByRole('button',{name:'关闭窗口'}).click();
  assert.deepEqual(c.failures,[]);
  c.save('E-results',{client:ended.detail,observed,replay:true});
  console.log('E 异常上报检查通过',observed,ended.detail);
}
module.exports.faults=faults;

async function resetAndReplay(c,previous,site='lake') {
  const {ctl,ops,press,checkText,snap}=c;
  await press('reset');
  await ctl.locator('#site').selectOption(site);
  await ctl.getByRole('button',{name:'取消',exact:true}).click();
  assert.ok((await ctl.locator('.desk-foot').innerText()).includes(previous));
  await press('reset');
  await ctl.locator('#site').selectOption(site);
  await press('reset-confirm');
  const next=await until(async()=>((await ctl.locator('.desk-foot').innerText()).match(/场景 ([0-9a-f]{12})/)||[])[1],v=>v&&v!==previous,'新场景');
  await checkText(ctl,'elapsed','00:00:00');
  await checkText(ctl,'phase','尚未取车');
  await checkText(ops,'phase','尚未取车');
  await press('records');
  await ctl.locator('#record').selectOption(previous);
  await press('replay');
  await ctl.getByText('复算一致').waitFor();
  const text=await c.content(ctl,'replay-result');
  await snap(ctl,'archive-'+previous);
  await ctl.getByRole('button',{name:'关闭窗口'}).click();
  await checkText(ctl,'elapsed','00:00:00');
  await checkText(ops,'phase','尚未取车');
  assert.ok((await ops.locator('.op-toolbar').innerText()).includes(next));
  assert.deepEqual(c.failures,[]);
  c.save('archive-'+previous,{next,replay:text,isolated:true,site});
  console.log('已核对跨场景归档',previous,'->',next,text);
  return next;
}
module.exports.resetAndReplay=resetAndReplay;
