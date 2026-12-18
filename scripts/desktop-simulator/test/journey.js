'use strict';
const assert=require('node:assert/strict');
const { VEHICLE }=require('../simulation');
const { until } = require('./clients');

const money=n=>'¥'+(n/100).toFixed(2);
const time=n=>[Math.floor(n/3600),Math.floor(n/60)%60,n%60].map(x=>String(x).padStart(2,'0')).join(':');

async function trip(c,x,{pilot=false,checkPaused}={}) {
  const {ctl,ops,admin,press,runStep,checkText,content,save,snap,wxSnap,data,tap,wxWait,wxText,observe}=c;
  const n=x.name;
  let d=await data();
  if(d.phase==='completed'){await tap('again');await wxWait(x=>x.dismissed,'返回首页');}
  if(d.phase!=='waiting'){
    await tap('fill');
    await wxWait(x=>x.typed===VEHICLE,'填写车号');
    await tap('reserve');
  }
  const waiting=await observe(n+' 取车','waiting','待上车');
  const order=waiting.orderNo;
  assert.ok(await ctl.locator('#drive').isDisabled());
  await admin('tab-orders');
  const row=ops.locator('.order-table tbody tr').filter({hasText:order});
  await row.getByText('待取车').waitFor();
  assert.equal(await row.getByText(VEHICLE,{exact:true}).count(),1);
  await admin('tab-map');
  await tap('start');
  await observe(n+' 上车','active','用车中');
  if(checkPaused)await checkPaused();
  await press('profile-instant');
  await until(()=>ctl.locator('#profile-instant').getAttribute('aria-pressed'),x=>x==='true','即时模式');
  let t=0,km=0;
  for(const [i,seconds] of x.drives.entries()){
    await press('drive');
    await until(()=>content(ctl,'speed'),text=>text.includes('12.0'),'起步');
    await runStep(seconds);t+=seconds;km+=seconds/300;
    await wxWait(d=>d.speed==='12.0'&&d.detail?.duration===time(t)&&d.detail.km===km.toFixed(3),'行驶里程 '+km);
    assert.ok(await ctl.locator('#mode-direct').isDisabled(),'行驶中禁止改线');
    if(x.stops[i]){
      await tap('parking');
      await observe(n+' 第 '+(i+1)+' 次临停','parked','临时停车');
      assert.ok(await ctl.locator('#drive').isDisabled());
      await runStep(x.stops[i]);t+=x.stops[i];
      const parked=await wxWait(d=>d.detail?.duration===time(t)&&d.detail.current===time(x.stops[i]),'临停时长');
      assert.equal(parked.detail.count,i+1);
      assert.equal(parked.detail.km,km.toFixed(3));
      await checkText(ops,'fee-parking','¥'+parked.detail.extra);
      if(i===0){
        await admin('tab-orders');
        await row.locator('.parking-badge').getByText(time(x.stops[i]).slice(3)).waitFor();
        await row.getByText('详情').click();
        const drawer=ops.locator('.el-drawer');
        await drawer.getByText(order,{exact:true}).waitFor();
        assert.equal(await drawer.getByText('追加备注',{exact:true}).count(),0);
        await snap(ops,n+'-order');
        await ops.keyboard.press('Escape');
        await drawer.waitFor({state:'hidden'});
        await admin('tab-map');
        await wxSnap(n+'-parked');
      }
      await tap('parking');
      await observe(n+' 解除临停','active','用车中',d=>d.speed==='0.0');
      if(x.wait){
        await runStep(x.wait);t+=x.wait;
        const after=await wxWait(d=>d.detail?.duration===time(t),'等待重新起步');
        assert.equal(after.speed,'0.0');
        assert.equal(after.detail.km,parked.detail.km);
        assert.equal(after.detail.parking,parked.detail.parking);
        await checkText(ops,'trip-km',parked.detail.km+' km');
        await checkText(ops,'parking-duration',(i+1)+' 次 · '+parked.detail.parking);
        await snap(ctl,n+'-wait');
      }
    }
  }
  await press('stop');
  await wxWait(d=>d.canEnd&&d.speed==='0.0','允许还车');
  await tap('ask-end');await wxWait(d=>d.confirm,'二次确认');
  await tap('end');
  const done=await observe(n+' 还车','completed','已完成');
  assert.equal(done.orderNo,order);
  assert.equal(done.detail.duration,time(x.minutes*60));
  assert.equal(done.detail.km,(x.meters/1000).toFixed(3));
  assert.equal(done.detail.parking,time(x.stops.reduce((a,b)=>a+b,0)));
  assert.equal(done.detail.count,x.stops.length);
  assert.deepEqual(['time','distance','extra','total','paid'].map(k=>'¥'+done.detail[k]),[...x.fare,0].map(money));
  assert.equal(await wxText('total'),money(x.fare[3]));
  assert.equal(await wxText('paid'),'¥0.00');
  for(const p of [ctl,ops]){
    for(const [i,id] of ['fee-time','fee-distance','fee-parking','total'].entries()){
      await checkText(p,id,money(x.fare[i]));
    }
    await checkText(p,'paid','实扣 ¥0.00');
    await checkText(p,'trip-km',(x.meters/1000).toFixed(3)+' km');
  }
  await checkText(ops,'availability','可租用');
  await Promise.all([wxSnap(n+'-wechat'),snap(ctl,n+'-control'),snap(ops,n+'-operations')]);
  await tap('toggle-map');
  await wxWait(x=>x.showMap,'展开本单路线');
  await wxSnap(n+'-track');
  await tap('toggle-map');
  await wxWait(x=>!x.showMap,'收起路线');
  await admin('tab-orders');
  await row.getByText('已完成',{exact:true}).waitFor();
  await admin('tab-finance');
  const bill=ops.locator('.settlement-panel tbody tr').filter({hasText:order});
  await bill.getByText('模拟结算').waitFor();
  assert.equal(await ops.locator('.metric-strip').getByText('¥0.00').count(),3);
  assert.equal(await ops.locator('.cash-panel').count(),0);
  await bill.getByText('详情').click();
  const detail=ops.locator('.el-drawer');
  await detail.getByText(order,{exact:true}).waitFor();
  const fields=(await detail.locator('.detail-descriptions').innerText()).replace(/\s/g,'');
  for(const [i,k] of ['时长费','里程费','临停费','模拟行程实付'].entries()){
    const expected=k+money(i===3?0:x.fare[i]);
    assert.ok(fields.includes(expected),fields+' 缺少 '+expected);
  }
  assert.equal(await detail.locator('.finance-equation .result strong').innerText(),money(x.fare[3]));
  assert.equal(await detail.getByText('新增人工调账').count(),0);
  await snap(ops,n+'-finance');
  await ops.keyboard.press('Escape');await detail.waitFor({state:'hidden'});
  await admin('tab-map');
  if(pilot){
    await admin('tab-evidence');
    await checkText(ops,'audit-id',order);
    await checkText(ops,'audit-total',money(x.fare[3]));
    await snap(ops,n+'-evidence');
    assert.deepEqual(c.failures,[]);
    await admin('tab-map');
    return order;
  }
  await press('records');await press('replay');
  await ctl.getByText('复算一致').waitFor();
  await snap(ctl,n+'-replay');
  await ctl.getByRole('button',{name:'关闭窗口'}).click();
  assert.deepEqual(c.failures,[]);
  save(n+'-results',{order,vehicle:VEHICLE,client:done.detail,finance:fields,replay:true,available:true});
  console.log(n,'三端同单',order,fields,'复算一致');
  return order;
}
module.exports={trip};
