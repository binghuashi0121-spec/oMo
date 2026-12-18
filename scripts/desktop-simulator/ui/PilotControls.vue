<script setup>
import {computed} from 'vue';
const props=defineProps({s:Object,disabled:Boolean,submit:Function});
const lab=computed(()=>props.s.lab);
const raceText={armed:'下一次确认车号时，两名游客同时申请。',won:'你已取到车 · 另一位游客未获得订单和位置',lost:'模拟游客已取到车 · 你的游客端无法查看对方订单和位置',check:'争车结果需检查'};
const hint=computed(()=>lab.value.blocked?'游客连接已中断，请查看运营后台后恢复连接。':
  lab.value.fault==='before'?'下次还车请求将无法送达，车辆通信保持原状态。':
  lab.value.fault==='after'?'下次还车受理后丢弃回执，游客端将等待确认。':
  raceText[lab.value.race]||'模拟故障仅影响本场。切换场景会保留原单。');
function run(op,value=null){
  return props.submit('/sim/lab',{run:props.s.run,rev:props.s.rev,op,value});
}
</script>
<template>
  <section class="lab sheet" aria-label="联调演练">
    <div class="lab-row">
      <strong>联调演练</strong>
      <select aria-label="恢复演练" id="scene-select" :disabled="disabled" :value="lab.current"
        @change="run('switch',$event.target.value)">
        <option v-for="id in lab.slots" :key="id" :value="id">存档 {{id.slice(-8)}}</option>
      </select>
      <button class="btn" id="new-scene" :disabled="disabled" @click="run('new')">新建场景</button>
      <button class="btn" id="race" :class="{accent:lab.race==='armed'}" :disabled="disabled||!s.available" @click="run('race',lab.race!=='armed')">{{ lab.race==='armed'?'取消争车':'双人争车' }}</button>
      <select aria-label="模拟游客端断网" id="network" :disabled="disabled||lab.blocked" :value="lab.fault"
        @change="run('network',$event.target.value)">
        <option value="">游客网络正常</option><option value="before">还车请求未送达</option><option value="after">受理后丢失回执</option>
      </select>
      <button class="btn accent" v-if="lab.blocked" id="reconnect" :disabled="disabled" @click="run('network','')">恢复游客连接</button>
      <button class="btn" id="restart" :disabled="disabled" @click="run('restart')">重启联调后端</button>
    </div>
    <div class="lab-hint" aria-live="polite"><span id="lab-state">{{ hint }}</span><small id="restart-count" v-if="lab.restarts">本机后端已重启 {{lab.restarts}} 次</small></div>
  </section>
</template>
<style scoped>
.lab{padding:11px var(--inner)}
.lab-row,.lab-hint{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.lab-row strong{margin-right:8px}
.lab-row .btn,.lab-row select{min-height:34px;font-size:13px}
.lab-row #restart{margin-left:auto}
.lab-hint{justify-content:space-between;color:var(--muted);font-size:13px;margin-top:7px}
</style>
