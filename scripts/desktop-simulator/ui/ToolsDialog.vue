<script setup>
import { computed, ref, nextTick } from 'vue';
import { request, problems, duration, price } from './client.js';
import Icon from '@/components/AppIcon.vue';
import code from './vehicle.svg';

const props=defineProps({s:Object,disabled:Boolean,act:Function,submit:Function});
const box=ref(), tab=ref(''), site=ref('lake'), record=ref(null), records=ref([]), replay=ref(null);
const level=ref(85), notice=ref(''), pending=ref(false), snapshot=ref(null);
const titles={fault:'车辆与通信异常',records:'演练记录与复算',reset:'重置本场演练',code:'本机模拟车号'};
const valid=computed(()=>Number.isInteger(level.value)&&level.value>=0&&level.value<=100);
async function open(value){
  tab.value=value;
  notice.value='';
  level.value=Math.round(props.s.vehicle.battery);
  site.value=props.s.siteKey;
  snapshot.value={run:props.s.run,rev:props.s.rev};
  record.value=props.s.run;
  replay.value=null;
  await nextTick();
  box.value.showModal();
  if(tab.value==='records'){
    records.value=[];
    try {records.value=await request('/sim/records');}
    catch {notice.value='读取本机归档失败，请检查服务。';}
  }
}
function close(){box.value.close();}
defineExpose({open,close});
async function reset(){
  const ok=await props.submit('/sim/reset',{...snapshot.value,site:site.value,confirm:'RESET_LOCAL'});
  if(ok)close();
  else notice.value='本次未重置。请关闭弹窗并确认最新场景。';
}
async function check(){
  pending.value=true;notice.value='';replay.value=null;
  try {replay.value=await request('/sim/replay',{run:record.value});}
  catch(e){notice.value=e.status?e.message:'复算未完成，请检查本机服务。';}
  finally{pending.value=false;}
}
async function apply(type,args){
  notice.value=await props.act(type,args)?'':'操作未生效，请检查演练状态。';
}
</script>

<template>
  <dialog ref="box" class="tools" aria-labelledby="tools-title">
    <header class="sheet-heading">
      <h2 id="tools-title">{{ titles[tab] }}</h2>
      <button class="icon-btn" @click="close" aria-label="关闭窗口"><Icon name="close"/></button>
    </header>
    <div class="dialog-body">
      <p v-if="notice" class="warn" role="alert">{{ notice }}</p>
      <template v-if="tab==='fault'">
        <div class="fault-list">
          <button v-for="([name,hint],key) in problems" :key="key" :id="'fault-'+key"
            :aria-pressed="s.faults[key]" :disabled="disabled" @click="apply('inject',{key,on:!s.faults[key]})">
            <span>{{ name }}<small>{{ hint }}</small></span><i/><b>{{ s.faults[key]?'已开启':'关闭' }}</b>
          </button>
        </div>
        <form class="battery-setting" @submit.prevent="apply('battery',{level})">
          <label>电量 <input id="battery" type="number" v-model.number="level" required min="0" max="100" step="1"> %</label>
          <button type="submit" class="btn" :disabled="disabled||!valid||s.faults.low">设置电量</button>
          <small>恢复后需手动起步</small>
        </form>
        <div class="transport" aria-label="上报统计" id="link">
          <span>有效 {{ s.link.accepted }}</span><span>拒收 {{ s.link.rejected }}</span>
          <span>丢失 {{ s.link.lost }}</span><span>去重 {{ s.link.duplicates }}</span>
        </div>
        <p v-if="s.raw" class="muted">最近原始上报 {{ s.raw.meters.toFixed(1) }} 米 · 经度 {{ s.raw.point.longitude.toFixed(6) }}°</p>
      </template>
      <template v-else-if="tab==='reset'">
        <p>当前场景 {{ snapshot.run }} 的输入、订单和事件将保存在本机。重置后，新场景从零时刻暂停开始。</p>
        <p v-if="s.occupied" class="warn">当前模拟订单仍在用车流程中。重置会中断本次演练，不生成还车结算。</p>
        <label class="select-line">下一场景
          <select id="site" v-model="site"><option value="lake">湖畔示范景区 · 环线</option><option value="tianma">天马山景区 · 往返</option></select>
        </label>
        <div class="end-row"><button class="btn" @click="close">取消</button>
          <button class="btn danger" id="reset-confirm" :disabled="disabled" @click="reset">保存并重置</button></div>
      </template>
      <template v-else-if="tab==='records'">
        <label class="select-line">演练记录
          <select id="record" v-model="record" @change="replay=null" :disabled="pending">
            <option :value="s.run">当前 · {{ s.run }}</option>
            <option v-for="r in records" :key="r.run" :value="r.run">{{ new Date(r.mtime).toLocaleString('zh-CN',{hour12:false}) }} · {{ r.run }}</option>
          </select>
        </label>
        <p class="muted">按原始输入独立重放，比较车辆、轨迹、订单、费用和异常处置。当前场景保持不变。</p>
        <button class="btn accent" id="replay" :disabled="pending||disabled" @click="check">{{ pending?'正在复算…':'重放并核对' }}</button>
        <div v-if="replay" id="replay-result" class="replay-result" role="status">
          <b :class="replay.matches?'ok':'warn'">{{ replay.matches?'复算一致':'复算存在差异' }}</b>
          <p>{{ replay.steps }} 次操作 · {{ replay.events }} 条事件 · {{ duration(replay.elapsed) }}</p>
          <p v-if="replay.order">{{ replay.order.id }}<span v-if="replay.order.fee"> · {{ price(replay.order.fee.total) }}</span></p>
          <small>结果摘要 {{ replay.digest.slice(0,16) }}</small>
        </div>
      </template>
      <template v-else-if="tab==='code'">
        <div class="qr">
          <img :src="code" alt="仅含本机模拟车号的二维码"/>
          <b>{{ s.vehicle.id }}</b>
          <p>在微信开发者工具里点「填入车号」或输入上方编号。二维码仅含车号，不含凭据。</p>
        </div>
      </template>
    </div>
  </dialog>
</template>
