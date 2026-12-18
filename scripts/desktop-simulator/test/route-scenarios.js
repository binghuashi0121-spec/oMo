'use strict';
const assert=require('node:assert/strict');
const {board,finish}=require('./scenarios');
const {sites}=require('../routes');

async function apply(c) {
  await c.press('apply-route');
  await c.ctl.locator('#apply-route').waitFor({state:'hidden'});
  assert.equal(await c.ctl.locator('.sim-alert').count(),0);
}
async function readPreview(c) {
  const text=await c.ctl.locator('.setting-title').first().innerText();
  const found=text.match(/预览 (\d+) 米/);
  assert.ok(found,text);
  return Number(found[1]);
}
async function arrive(c,seconds,expected) {
  await c.press('drive');await c.runStep(seconds);
  await c.ctl.getByText('已到目的地',{exact:false}).waitFor();
  const result=await c.wxWait(d=>d.canEnd&&d.speed==='0.0'&&d.detail.km===expected,'停在目的地');
  await c.checkText(c.ops,'trip-km',expected+' km');
  assert.ok(await c.ctl.locator('#drive').isDisabled());
  assert.ok(await c.ctl.locator('#mode-road').isEnabled());
  assert.equal(result.phase,'active');
  return result;
}

async function endpoint(c,mode) {
  const {ctl,ops,press,checkText,wxSnap,snap}=c;
  const name=mode==='road'?'F':'G';
  const order=await board(c,name);
  await press('mode-'+mode);
  await ctl.locator('#point').selectOption('4');
  const meters=mode==='road'?331:267;
  assert.equal(await readPreview(c),meters);
  await snap(ctl,name+'-preview');
  await apply(c);
  await checkText(ctl,'trip-km','0.000 km');
  const done=await arrive(c,180,(meters/1000).toFixed(3));
  const end=sites.lake.points[4];
  assert.ok(done.position.includes(end.longitude.toFixed(5))&&done.position.includes(end.latitude.toFixed(5)));
  await c.tap('toggle-map');await c.wxWait(x=>x.showMap,'查看路线');
  await Promise.all([wxSnap(name+'-target'),snap(ctl,name+'-target'),snap(ops,name+'-position')]);
  await c.tap('toggle-map');
  const final=await finish(c,name);
  assert.equal(final.orderNo,order);
  assert.equal(final.detail.total,'11.50');
  c.save(name+'-results',{mode,meters,client:done.detail,end:done.position,heldUntilReturn:true});
  console.log(name,order,'到达后停稳，确认还车后释放',done.position,done.detail.km+' km');
}

async function pick(ctl,x,y) {
  const map=ctl.locator('svg.geo-map');
  const box=await map.boundingBox();
  await map.click({position:{x:box.width*x,y:box.height*y}});
}
async function switchRoute(c){
  const {ctl,ops,press,checkText,wxWait,runStep,snap}=c;
  const id=await board(c,'H','instant');
  await press('mode-direct');await pick(ctl,.49,.52);
  const first=await readPreview(c);
  assert.ok(first>80&&first<160);
  await apply(c);await press('drive');await runStep(60);
  const parked=await wxWait(v=>v.canEnd&&Number(v.detail?.km)>0,'地图点选到达');
  assert.equal(parked.orderNo,id);
  await press('mode-road');
  await ctl.locator('#point').selectOption('4');
  const recommended=await readPreview(c);
  await snap(ctl,'H-recommended');
  await press('entry');await pick(ctl,.30,.53);
  const custom=await readPreview(c);
  assert.ok(Math.abs(recommended-custom)>5);
  await snap(ctl,'H-adjusted');
  await apply(c);
  await checkText(ops,'trip-km',parked.detail.km+' km');
  assert.equal((await c.data()).orderNo,id);
  await press('drive');await runStep(8);await press('stop');
  const mid=await wxWait(v=>v.canEnd&&v.detail.km!==parked.detail.km,'改线后停车');
  assert.ok(Math.abs(Number(mid.detail.km)-Number(parked.detail.km)-8/300)<.001);
  await press('mode-preset');await apply(c);await runStep(5);
  const after=await wxWait(v=>v.detail.duration==='00:01:13','改线不增里程');
  assert.equal(after.detail.km,mid.detail.km);
  assert.equal(after.detail.count,0);
  assert.equal(after.orderNo,id);
  await press('drive');await runStep(15);await press('stop');
  await wxWait(v=>v.canEnd&&v.detail.duration==='00:01:28','等待本次停车的最终上报');
  const end=await finish(c,'H');
  assert.equal(end.orderNo,id);
  assert.ok(Math.abs(Number(end.detail.km)-Number(mid.detail.km)-.05)<.001);
  c.save('H-results',{first,recommended,custom,afterFirst:parked.detail.km,afterSwitch:mid.detail.km,end:end.detail});
  console.log('H 改线通过',id,first,recommended,custom,parked.detail.km,mid.detail.km,end.detail.km);
}

module.exports={endpoint,switchRoute};

async function runningClock(c) {
  const {ctl,ops,press,wxWait,content,snap,checkText}=c;
  const order=await board(c,'I','instant');
  await press('mode-preset');
  await apply(c);
  await ctl.getByRole('button',{name:'10×',exact:true}).click();
  await press('drive');
  const asSeconds=time=>time.split(':').reduce((x,y)=>x*60+Number(y),0);
  const start=asSeconds(await content(ctl,'elapsed'));
  const wall=performance.now();
  await press('clock');
  await ctl.getByText('模拟时间运行中').waitFor();
  assert.ok(await ctl.locator('#step').isDisabled());
  await wxWait(v=>!v.paused&&v.speed==='12.0'&&v.rate===10,'10 倍速');
  console.log('I 10× 正在运行 30 秒');
  const {setTimeout:delay}=require('node:timers/promises');
  await delay(Math.max(0,30000-(performance.now()-wall)));
  await press('clock');
  const actualMs=Math.round(performance.now()-wall);
  await ctl.getByText('时间已暂停').waitFor();
  const second=asSeconds(await content(ctl,'elapsed'))-start;
  const sample=await wxWait(v=>v.paused&&v.speed==='12.0','暂停后保持当前车速');
  assert.equal(sample.canEnd,false);
  await press('stop');
  const halted=await wxWait(v=>v.canEnd,'时钟暂停期间停车');
  assert.equal(halted.orderNo,order);
  assert.equal(halted.detail.count,0);
  const distance=Number(halted.detail.km)*1000;
  assert.ok(Math.abs(second-300)<10 && Math.abs(second-actualMs/100)<3,'演练机时钟不符合 10 倍速');
  assert.ok(Math.abs(distance-second*10/3)<4,'行驶时间与里程不一致');
  await checkText(ops,'trip-km',halted.detail.km+' km');
  await snap(ctl,'I-clock');
  await finish(c,'I');
  c.save('I-results',{actualMs,seconds:second,meters:distance,order});
  console.log('I 时间与里程核对通过',order,{actualMs,second,distance});
}
module.exports.runningClock=runningClock;

async function exactClock(c) {
  const {board,finish}=require('./scenarios');
  const {until}=require('./clients');
  const order=await board(c,'J','instant');
  assert.equal((await c.data()).site,'天马山景区');
  await c.press('drive');await c.runStep(300);
  await c.wxWait(d=>d.detail.duration==='00:05:00' && d.detail.km==='1.000','一公里');
  await c.press('stop');
  await c.wxWait(d=>d.canEnd,'手动停稳');
  await c.tap('ask-end');
  const before=await c.wxWait(d=>d.confirm,'还车预览');
  assert.equal(before.detail.total,'12.50');
  await c.wxSnap('J-confirm');
  await c.snap(c.ops,'J-1000');
  await c.press('jump-1');
  await until(c.currentError,v=>v?.includes('重新确认'),'金额变化后旧确认失效');
  await c.wxSnap('J-expired');
  await c.checkText(c.ops,'phase','用车中');
  await c.tap('message');
  await c.syncAfterError();
  assert.equal((await c.data()).confirm,false);
  const end=await finish(c,'J');
  assert.equal(end.detail.km,'1.000');
  assert.equal(end.orderNo,order);
  assert.equal(end.detail.total,'13.00');
  c.save('J-results',{elapsedAtFirstConfirm:300,kmAtFirstConfirm:'1.000',oldConfirmationCancelled:true,client:end.detail});
  console.log('J 300 秒 1.000km，金额变化后原确认失效，二次确认成功',order);
}
module.exports.exactClock=exactClock;
