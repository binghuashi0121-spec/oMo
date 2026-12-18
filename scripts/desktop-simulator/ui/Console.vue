<script setup>
import {computed, ref, watch} from 'vue';
import Icon from '@/components/AppIcon.vue';
import logo from '@/assets/brand/oMo_logo.png';
import {useScene,adminUrl} from './client.js';
import routes from '../routes.js';
import RouteMap from './RouteMap.vue';
import PilotControls from './PilotControls.vue';
import SimClock from './SimClock.vue';
import ToolsDialog from './ToolsDialog.vue';
import OrderSummary from './OrderSummary.vue';
import Telemetry from './Telemetry.vue';
import Timeline from './Timeline.vue';

const {s, busy, error, lost, act, submit, reconnect}=useScene('console');
const disabled=computed(()=>busy.value||!!lost.value);
const v=computed(()=>s.value.vehicle);
const dialog=ref(null), speed=ref(12), speedEdit=ref(false);
const edit=ref(false),mode=ref('preset'),to=ref(null),entry=ref(null),picking=ref('');
const modes={preset:'预设路线',road:'沿线选点',direct:'自由直线'};
const activeFaults=computed(()=>Object.keys(s.value.faults).filter(k=>s.value.faults[k]));
const proposal=computed(()=>{
  if(!edit.value||v.value.moving)return null;
  const route=mode.value==='road'&&!to.value?'preset':mode.value;
  if(route==='direct'&&!to.value)return null;
  return routes.plan(s.value.site,v.value.point,route,to.value,entry.value);
});
const route=computed(()=>proposal.value||s.value.route);
const valid=computed(()=>proposal.value?.distance>.01 && (mode.value==='preset'||to.value));
const nodeIndex=computed(()=>s.value.site.points.findIndex(p=>to.value && p.latitude===to.value.latitude && p.longitude===to.value.longitude));
const recommend=computed(()=>routes.nearest(s.value.site,v.value.point));
const accessDistance=computed(()=>route.value.entry?routes.distanceMeters(v.value.point,route.value.entry):0);
const info=computed(()=>{
  const a=s.value, t=a.order;
  if(t?.gap?.uncertain)return '恢复上报的里程待核查，保留原单。请查看运营后台。';
  if(t?.phase==='return_pending')return a.canEnd?'里程和停稳已核实，等待游客确认还车。':'已暂停新增费用，保留占用，等待核查。';
  if(a.unsafe)return a.unsafe+'，请检查异常开关和有效上报。';
  if(v.value.battery<=10)return '低电量保护，恢复电量后才可起步。';
  if(!a.occupied)return '请先在微信开发者工具中取车并确认上车。';
  if(t.phase==='waiting')return '等待游客在小程序确认上车。';
  if(t.phase==='stopping')return a.paused?'请推进时间至停稳，临停才会开始计时。':'车辆正在停车，等待有效上报后开始临停。';
  if(t.phase==='parked')return '临停计时中，请先在小程序结束临停。';
  if(edit.value)return '确认或取消路线预览后可起步。';
  if(v.value.moving&&a.paused)return a.pilot?'手动推进时间，观察行驶里程。':'时钟已暂停，点击「运行时间」或手动推进。';
  if(v.value.moving)return v.value.target?'控制台停车仅停止行驶，临停由游客发起。':'减速中，停稳后可改线或还车。';
  if(!a.route.remaining.length)return '已到目的地，请重新选点或由游客还车。';
  if(a.faults.delay)return '正模拟通信延迟，解除后再确认还车。';
  if(!v.value.kph)return '请先设置大于零的起步速度。';
  return '车辆已停稳，等待手动起步或游客还车。';
});
const mayDrive=computed(()=>s.value.order?.phase==='active' && !s.value.order?.gap && !s.value.unsafe &&
  !v.value.moving && v.value.kph>0 && v.value.battery>10 && s.value.route.remaining.length && !edit.value);
function cancel() {
  edit.value=false;
  picking.value='';
  to.value=entry.value=null;
  mode.value=s.value.route.mode;
}
function selectMode(value){
  if(disabled.value||v.value.moving)return;
  mode.value=value;
  edit.value=true;
  if(value==='preset') to.value=null;
  if(value==='direct') entry.value=null;
  picking.value=value==='preset'?'':'目的地';
}
function choose(p){
  if(!picking.value || !edit.value || v.value.moving)return;
  if(picking.value==='接入点'){
    entry.value=routes.nearest(s.value.site,p).point;
    picking.value=mode.value==='preset'?'':'目的地';
  }else to.value=p;
}
async function confirmRoute(){
  const args={mode:mode.value};
  if(to.value)args.to=to.value;
  if(entry.value)args.entry=entry.value;
  if(valid.value && await act('route',args))cancel();
}
async function setSpeed(){
  speedEdit.value=false;
  if(!Number.isFinite(speed.value)||speed.value<0||speed.value>18){
    error.value='请输入 0 至 18 km/h。';
  }else await act('speed',{kph:speed.value});
  speed.value=v.value.kph;
}
watch(()=>s.value?.run,(run,old)=>{
  if(old)dialog.value?.close();
  speed.value=v.value.kph;
  cancel();
});
watch(()=>s.value?.vehicle.kph,x=>{if(!speedEdit.value)speed.value=x;});
watch(()=>s.value?.vehicle.moving,moving=>{if(moving)cancel();});
</script>

<template>
  <div class="sim console-app">
    <header class="mast">
      <div class="brand"><img :src="logo" alt="oMo"><h1>虚拟车辆控制台</h1><span class="local-marker">{{ s?.pilot?'本机联调':'本机演练' }}</span></div>
      <nav v-if="s">
        <a class="admin-link" :href="adminUrl" target="_blank" rel="noopener noreferrer"><Icon name="monitor"/>只读运营后台</a>
        <button v-if="!s.pilot" class="link" @click="dialog.open('records')" id="records"><Icon name="list"/>演练记录</button>
        <button v-if="!s.pilot" class="link" @click="dialog.open('reset')" id="reset"><Icon name="refresh"/>重置场景</button>
      </nav>
    </header>
    <div v-if="lost || error" class="sim-alert" role="alert">
      <span>{{ lost || error }}</span>
      <button class="link" @click="error='';reconnect()">{{ lost?'重新连接':'知道了' }}</button>
    </div>
    <main v-if="s" class="desk">
      <PilotControls v-if="s.pilot" :s="s" :disabled="disabled" :submit="submit"/>
      <SimClock :s="s" :disabled="disabled" @command="act"/>
      <div class="drive-area">
        <section class="sheet map-sheet" aria-label="本机路线">
          <header class="sheet-heading">
            <h2><Icon name="map-pin"/>{{ s.site.name }}</h2>
            <span class="muted">{{ s.site.loop?'环线':'往返' }} · {{ Math.round(s.site.length) }} 米{{ s.site.loop?'':'（单程）' }}</span>
            <span class="map-type">本地路线简图</span>
          </header>
          <RouteMap :s="s" :proposal="proposal" :picking="picking" @choose="choose"/>
          <Telemetry :s="s"/>
        </section>
        <aside class="sheet controls">
          <header class="sheet-heading">
            <button class="vehicle-title" @click="dialog.open('code')" id="qr" title="查看模拟车号和二维码">
              <Icon name="vehicle"/>{{ v.id }}<Icon name="overview"/>
            </button>
            <span class="indicator" :class="{warn:s.unsafe||v.battery<=10}">{{ s.unsafe || (v.battery<=10?'电量低':v.moving?(v.target?'行驶中':'减速中'):'已停稳') }}</span>
          </header>
          <div class="drive-options">
            <div class="setting-title">
              <h3>行驶路线</h3>
              <span class="muted">{{ edit?'预览':'剩余' }} {{ edit&&!valid?'—':Math.round(route.distance)+' 米' }}</span>
            </div>
            <div class="toggle modes">
              <button v-for="(label,key) in modes" :key="key" :id="'mode-'+key" :aria-pressed="mode===key"
                :disabled="disabled||v.moving" @click="selectMode(key)">{{ label }}</button>
            </div>
            <div v-if="edit" class="proposal">
              <div v-if="mode!=='preset'" class="pick-destination">
                <button class="link" :aria-pressed="picking==='目的地'" @click="picking='目的地'">选择目的地</button>
                <select aria-label="目的地节点" id="point" :value="nodeIndex" @change="to=s.site.points[Number($event.target.value)]||null;picking='目的地'">
                  <option :value="-1">{{ to?'自选位置':'地图点选或选节点' }}</option>
                  <option v-for="(point,i) in s.site.points.slice(0,s.site.loop?-1:undefined)" :key="i" :value="i">P{{ i+1 }}</option>
                </select>
              </div>
              <div v-if="mode!=='direct'" class="pick-destination">
                <span>{{ entry?'手动接入':'最近接入' }} · {{ Math.round(accessDistance) }} 米</span>
                <button v-if="entry" class="link" @click="entry=null;picking=mode==='preset'?'':'目的地'">推荐 {{ Math.round(recommend.distance) }} 米</button>
                <button class="link" @click="picking='接入点'" id="entry">改选接入点</button>
              </div>
              <p v-if="to&&!valid" class="warn">所选位置与当前位置重合</p>
              <div class="end-row"><button class="btn" @click="cancel">取消</button>
                <button class="btn accent" id="apply-route" @click="confirmRoute" :disabled="!valid||disabled">确认路线</button>
              </div>
            </div>
            <p class="route-text" v-else>{{ v.moving?'停车后可更换路线和目的地。':mode==='preset'?(s.site.loop?'沿节点顺序循环行驶。':'在路线两端之间往返。'):'到达后自动停车，订单继续计时。' }}</p>
            <div class="setting-title">
              <h3>变速方式</h3>
              <div class="toggle profile">
                <button v-for="(label,key) in {smooth:'平滑',instant:'即时'}" :key="key" :id="'profile-'+key"
                  :aria-pressed="v.profile===key" :disabled="disabled||v.moving" @click="act('profile',{mode:key})">{{ label }}</button>
              </div>
            </div>
            <div class="setting-title speed-title">
              <label for="speed-range">{{ v.moving?'目标速度':'起步速度' }}</label>
              <span><input id="speed-setting" type="number" aria-label="设定车速" min="0" max="18" step="0.1" :value="v.moving&&!v.target?0:speed"
                @input="speedEdit=true;speed=$event.target.valueAsNumber" @change="setSpeed" @keyup.enter="$event.target.blur()" :disabled="disabled||(v.moving&&!v.target)"> km/h</span>
            </div>
            <input type="range" min="0" max="18" step="0.1" id="speed-range" :value="v.moving&&!v.target?0:speed"
              :disabled="disabled||(v.moving&&!v.target)" @input="speedEdit=true;speed=Number($event.target.value)" @change="setSpeed">
            <div class="speed-labels"><span>0</span><span>6</span><span>12</span><span>18</span></div>
            <div class="drive-buttons">
              <button id="drive" class="btn accent" :disabled="disabled||!mayDrive" @click="act('drive')">{{ s.occupied&&(s.order?.meters||s.order?.sessions.length)?'继续行驶':'起步' }}</button>
              <button id="stop" class="btn" :disabled="disabled||!v.target" @click="act('stop')">停车</button>
            </div>
            <p class="drive-info" role="status">{{ info }}</p>
          </div>
          <button class="fault-trigger" id="faults" @click="dialog.open('fault')">
            <Icon name="pulse"/>异常与电量<span :class="{warn:activeFaults.length}">{{ activeFaults.length?activeFaults.length+' 项开启':'正常' }}</span><Icon name="arrow"/>
          </button>
        </aside>
      </div>
      <div class="review-row"><OrderSummary :s="s"/><Timeline :s="s"/></div>
      <footer class="desk-foot">
        <span>场景 {{ s.run }} · 仅本机数据</span>
        <span>GCJ-02 · {{ v.point.longitude.toFixed(6) }}° E　{{ v.point.latitude.toFixed(6) }}° N</span>
      </footer>
      <ToolsDialog ref="dialog" :s="s" :disabled="disabled" :act="act" :submit="submit"/>
    </main>
    <div v-else-if="!lost" class="startup" role="status">正在连接本机车辆…</div>
  </div>
</template>
