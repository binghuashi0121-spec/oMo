<script setup>
import {computed, ref, shallowRef, watch} from 'vue';
import {duration, price, phaseNames, request} from './client.js';
import Icon from '@/components/AppIcon.vue';
const props=defineProps({s:Object});
const choice=ref(''), report=shallowRef(null), error=ref('');
const id=computed(()=>choice.value||props.s.orders[0]?.id);
const order=computed(()=>report.value?.order);
const fee=computed(()=>order.value?.fee);
const rows=computed(()=>report.value?.timeline||[]);
const latest=computed(()=>rows.value.at(-1));
const lastReport=computed(()=>rows.value.findLast(x=>x.accepted)?.accepted);
const lost=computed(()=>rows.value.findLast((x,i)=>x.offline&&!rows.value[i-1]?.offline));
const recovery=computed(()=>lost.value&&rows.value.findLast(x=>x.rev>lost.value.rev&&!x.offline&&x.accepted?.seq>lost.value.accepted?.seq));
const distance=m=>m==null?'—':(m/1000).toFixed(3)+' km';
const stamp=ms=>ms==null?'—':new Date(ms+8*3600000).toISOString().slice(5,19).replace('T',' ');
const relative=ms=>ms==null?'—':duration(ms-props.s.now+props.s.elapsed);
const delta=computed(()=>{
  const a=lost.value?.confirmedMeters,b=recovery.value?.accepted?.meters;
  return a==null||b==null?null:b-a;
});
const reason=computed(()=>{
  const o=order.value;
  if(o.phase==='completed')return '已核对并结算，车辆已释放';
  if(o.phase==='cancelled')return '取车已取消，车辆已释放';
  if(o.gap?.uncertain)return '里程差异待核查，车辆继续占用';
  if(latest.value?.offline)return o.review?'车辆离线，已停费并保留占用':'车辆离线，保留最后可信里程';
  if(latest.value?.unsafe)return latest.value.unsafe+'，暂不可结算';
  if(o.gap)return '等待新上报与停稳确认，车辆继续占用';
  if(o.review)return props.s.canEnd?'核验通过，等待原游客确认还车':'已停费，等待安全核验';
  return phaseNames[o.phase]+' · 车辆占用';
});
const actionNames={start:'确认上车',step:'手动推进',park:'申请临停',resume:'结束临停',reserve:'取车',end:'确认还车',inject:'通信与车况变化',returnOffline:'离线还车'};
let version=0;
async function reload(){
  const n=++version, key=id.value;
  error.value='';
  if(key!==order.value?.id)report.value=null;
  if(!key)return;
  try{
    const next=await request('/sim/report/'+encodeURIComponent(key));
    if(n!==version)return;
    if(next.scene!==props.s.run||next.order.id!==key||next.rev<props.s.rev)throw Error();
    report.value=next;
  }catch{
    if(n===version){error.value='核查记录暂不可用，请重新读取。';report.value=null;}
  }
}
watch([id,()=>props.s.rev],reload,{immediate:true});
</script>

<template>
  <section class="audit">
    <header class="sheet audit-head">
      <h2><Icon name="list"/>订单核查</h2>
      <span class="muted">只读 · 北京时间</span>
      <select v-if="id" v-model="choice" aria-label="选择核查订单">
        <option value="">跟随最新订单</option>
        <option v-for="t in s.orders" :key="t.id" :value="t.id">{{ t.id }} · {{ phaseNames[t.phase] }}</option>
      </select>
    </header>
    <div v-if="error" class="sim-alert">{{error}} <button class="link" @click="reload">重试</button></div>
    <p v-else-if="!order" class="sheet empty">{{ id?'正在核对记录…':'本场尚无订单，请先在游客端取车。' }}</p>
    <template v-else>
      <article class="sheet audit-top">
        <div>
          <span class="muted">{{s.site.name}}　/　{{s.vehicle.id}}</span>
          <h3 id="audit-id">{{order.id}}</h3>
          <strong id="audit-reason" :class="order.settlement?'ok':(order.review||order.gap||latest.unsafe)?'warn':''">{{reason}}</strong>
        </div>
        <div v-if="fee" class="amount">
          <span>{{order.settlement?'模拟结算':order.review?'停费时金额':'预估费用'}}</span>
          <b id="audit-total">{{price(fee.total)}}</b><small>实际扣款 {{price(fee.paid)}}</small>
        </div>
      </article>
      <div class="audit-columns">
        <section class="sheet trail">
          <header class="sheet-heading"><h2><Icon name="pulse"/>事件时间线</h2><span class="muted">按受理顺序 · {{rows.length}} 次操作</span></header>
          <ol>
            <li v-for="r in rows" :key="r.rev" :class="{alert:r.offline||r.gap?.uncertain}">
              <div class="t-line"><strong>{{r.events.map(e=>e.label).join(' · ')||actionNames[r.action]||r.action}}</strong>
                <small>版本 {{r.rev}}</small></div>
              <p class="muted">现实接收 {{stamp(r.receivedAt)}}　模拟累计 {{relative(r.at)}}</p>
              <p v-for="(event,n) in r.events" :key="n" v-show="event.detail">{{relative(event.at)}}　{{event.detail}}</p>
              <div class="event-data"><span>{{phaseNames[r.phase]}}</span><span>计费 {{distance(r.confirmedMeters)}}</span><span v-if="r.fee">{{price(r.fee.total)}}</span></div>
              <details v-if="r.accepted||r.reported">
                <summary>查看上报证据{{r.offline?' · 离线前样本':''}}</summary>
                <template v-for="(sample,k) in {accepted:r.accepted,reported:r.reported}" :key="k">
                  <p v-if="sample&&(k==='accepted'||sample.seq!==r.accepted?.seq)">
                    {{k==='accepted'?'最近有效':'最近原始'}} #{{sample.seq}} · 模拟 {{relative(sample.at)}}<br/>
                    {{sample.point.longitude.toFixed(6)}}° E　{{sample.point.latitude.toFixed(6)}}° N<br/>
                    {{sample.speed.toFixed(1)}} km/h　电量 {{sample.battery.toFixed(1)}}%　表显 {{distance(sample.odometer)}}
                  </p>
                </template>
              </details>
            </li>
          </ol>
        </section>
        <div class="audit-rail">
          <section class="sheet">
            <header class="sheet-heading"><h2><Icon name="vehicle"/>里程依据</h2><small>按本单起点换算</small></header>
            <dl>
              <dt>失联前可信里程</dt><dd>{{distance(lost?.confirmedMeters)}}</dd>
              <dt>恢复后上报里程</dt><dd>{{distance(recovery?.accepted?.meters)}}</dd>
              <dt>恢复前后差额</dt><dd id="audit-delta" :class="{warn:order.gap?.uncertain}">{{distance(delta)}}</dd>
              <dt>实际计费里程</dt><dd>{{distance(fee?.meters)}}</dd>
              <dt>最近有效心跳（模拟）</dt><dd>{{stamp(lastReport?.at)}}</dd>
            </dl>
            <p v-if="order.gap" class="note">未核实的里程不计入费用。缺少上报时显示「—」。</p>
          </section>
          <section class="sheet">
            <header class="sheet-heading"><h2><Icon name="receipt"/>计费证据</h2><small>{{fee?.version||'尚未计费'}}</small></header>
            <dl>
              <dt>用车开始（模拟）</dt><dd>{{stamp(order.startedAt)}}</dd>
              <dt>离线受理（现实）</dt><dd>{{stamp(order.review?.receivedAt)}}</dd>
              <dt>停止新增费用（模拟）</dt><dd id="audit-cutoff">{{stamp(order.review?.cutoff??order.endedAt)}}</dd>
              <dt>订单结束（模拟）</dt><dd>{{stamp(order.endedAt)}}</dd>
              <template v-if="fee">
                <dt>时长费 · {{duration(fee.durationMs)}}</dt><dd>{{price(fee.time)}}</dd>
                <dt>里程费 · {{distance(fee.meters)}}</dt><dd>{{price(fee.distance)}}</dd>
                <dt>临停费 · {{duration(fee.parkingMs)}}</dt><dd>{{price(fee.parking)}}</dd>
                <dt v-if="order.review">停费时金额</dt><dd v-if="order.review">{{price(rows.find(r=>r.action==='returnOffline').fee.total)}}</dd>
                <dt>最终模拟结算</dt><dd>{{order.settlement?price(order.settlement.total):'尚未结算'}}</dd>
              </template>
            </dl>
            <div class="sessions" v-if="order.sessions.length">
              <p v-for="(part,i) in order.sessions" :key="i">第 {{i+1}} 次临停　{{stamp(part.startAt)}} 至 {{part.endAt?stamp(part.endAt):'计时中'}}</p>
            </div>
            <p class="note">每分钟 ¥0.50。前 1.5 公里 ¥10，超出每公里 ¥5。每次临停前 5 分钟免费，之后每 5 分钟 ¥8。不足一个单位按一个单位计。</p>
          </section>
        </div>
      </div>
    </template>
  </section>
</template>
<style scoped>
.audit,.audit-columns,.audit-rail{display:grid;gap:var(--gap);min-width:0;align-items:start}
.audit-head,.audit-top,.t-line,.event-data,.audit-head h2{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.audit-head,.audit-top,.empty{padding:16px var(--inner)}
.audit-head h2{font-size:17px}
.audit-head select{margin-left:auto;max-width:100%;padding:7px 10px;border:1px solid var(--line);border-radius:7px;background:white}
.audit-top,.t-line{justify-content:space-between}
.audit-top h3{font-size:19px;margin:5px 0;overflow-wrap:anywhere}
.amount{display:grid;text-align:right;font-size:13px;color:var(--muted)}
.amount b{font-size:28px;color:var(--orange)}
.audit-columns{grid-template-columns:minmax(0,1.45fr) minmax(375px,1fr)}
.audit .sheet-heading{justify-content:space-between}
.trail ol{list-style:none;padding:22px 24px 0 30px}
.trail li{position:relative;border-left:2px solid #e3ebe9;padding:0 0 23px 22px}
.trail li:last-child{border-color:transparent}
.trail li:before{content:'';position:absolute;left:-6px;top:4px;width:10px;height:10px;border-radius:50%;background:var(--green);box-shadow:0 0 0 4px #edf6f2}
.trail li.alert:before{background:var(--bright);box-shadow:0 0 0 4px var(--peach)}
.trail p,.event-data,.trail details,.note,.sessions{font-size:13px;margin-top:6px;line-height:1.7}
.event-data{color:#28615f}
.trail summary{cursor:pointer;color:#395878;width:fit-content}
.trail details p{color:var(--muted);background:var(--wash);padding:10px;border-radius:8px}
.audit dl{display:grid;grid-template-columns:1fr auto;gap:11px 12px;padding:var(--inner)}
.audit dt{color:var(--muted)}
.audit dd{text-align:right;font-weight:550}
.note,.sessions{padding:12px var(--inner);background:var(--wash);color:#566469;margin:0}
.sessions{background:white;border-top:1px solid var(--line)}
@media(max-width:850px){.audit-columns{grid-template-columns:1fr}.audit-head select{margin-left:0}.amount{text-align:left}}
</style>
