<script setup>
import {computed, ref, watch} from 'vue';
import Icon from '@/components/AppIcon.vue';
import logo from '@/assets/brand/oMo_logo.png';
import { useAppStore } from '@/stores/app';
import OrdersView from '@/views/OrdersView.vue';
import FinanceView from '@/views/FinanceView.vue';
import {duration, problems, useScene} from './client.js';
import RouteMap from './RouteMap.vue';
import Telemetry from './Telemetry.vue';
import OrderSummary from './OrderSummary.vue';
import Evidence from './Evidence.vue';
import Timeline from './Timeline.vue';

const app=useAppStore();
const {s,lost,reconnect}=useScene('admin');
const tabs={map:['车辆地图','map-pin'],orders:['订单查询','file-text'],finance:['财务结算','receipt']};
const tab=ref('map');
const warnings=computed(()=>Object.keys(s.value.faults).filter(k=>s.value.faults[k]).map(k=>problems[k][0]));
watch(()=>s.value?.run,()=>{
  app.scenicAreas=[{id:s.value.siteKey,name:s.value.site.name,shortName:s.value.site.name,status:'active'}];
  app.scenicAreasLoaded=true;
  app.selectScenicArea(s.value.siteKey);
  app.selectDataCategory('test');
});
const status=computed(()=>{
  const a=s.value;
  if(a.order?.phase==='return_pending'||a.order?.gap?.uncertain)return '待核查 · 车辆占用';
  if(a.unsafe)return a.unsafe;
  if(a.vehicle.battery<=10)return '低电量';
  if(a.occupied)return a.vehicle.speed>0?'行驶中':'用车占用';
  return a.available?'可租用':'暂不可租';
});
</script>

<template>
  <div class="sim operations">
    <header class="mast">
      <div class="brand"><img :src="logo" alt="oMo"/><h1>景区运营后台</h1><span class="local-marker">本机只读</span></div>
      <nav aria-label="运营导航">
        <button v-for="([text,icon],id) in tabs" :key="id" class="link" :id="'tab-'+id"
          :aria-current="tab===id?'page':undefined" @click="tab=id"><Icon :name="icon"/>{{ text }}</button>
        <button v-if="s?.pilot" id="tab-evidence" class="link" :aria-current="tab==='evidence'?'page':undefined" @click="tab='evidence'"><Icon name="list"/>异常核查</button>
      </nav>
    </header>
    <div v-if="lost" class="sim-alert" role="alert">{{ lost }}<button class="link" @click="reconnect">重新连接</button></div>
    <main v-if="s" class="desk">
      <div class="op-toolbar">
        <strong>{{ s.site.name }}</strong>
        <span class="muted">场景 {{ s.run }} · {{ s.paused?'时间已暂停':s.rate+'×' }}　{{ duration(s.elapsed) }}</span>
        <span>模拟行程 · 不计入经营实收</span>
      </div>
      <template v-if="tab==='map'">
        <div class="op-layers">
          <section class="sheet map-sheet">
            <header class="sheet-heading">
              <h2><Icon name="vehicle"/>{{ s.vehicle.id }}</h2>
              <span class="indicator" :class="{warn:!!s.unsafe||s.vehicle.battery<=10}" id="availability">{{ status }}</span>
              <span class="map-type">本地路线简图 · 最近有效位置</span>
            </header>
            <RouteMap :s="s"/>
            <Telemetry :s="s"/>
          </section>
          <div class="op-rail">
            <OrderSummary :s="s"/>
            <section class="sheet op-signal">
              <header class="sheet-heading">
                <h2><Icon name="pulse"/>车辆通信</h2>
                <span class="indicator" :class="{warn:warnings.length>0||!!s.unsafe}">{{ s.unsafe||(warnings.length?'演练异常':'正常') }}</span>
              </header>
              <p v-if="warnings.length" class="warn">{{ warnings.join('、') }}</p>
              <div class="transport"><span>有效 {{ s.link.accepted }}</span><span>拒收 {{ s.link.rejected }}</span><span>丢失 {{ s.link.lost }}</span><span>去重 {{ s.link.duplicates }}</span></div>
              <p v-if="s.unsafe||s.faults.delay" class="warn">显示最近有效数据，自动结算已暂停。</p>
            </section>
            <Timeline :s="s"/>
          </div>
        </div>
      </template>
      <Evidence v-else-if="tab==='evidence'" :s="s" :key="s.run"/>
      <div v-else class="op-pages workspace-page content-redesign" :key="s.run">
        <div class="active-line" v-if="s.order">
          <span>{{ s.occupied?'当前订单':'最近订单' }}</span><strong>{{ s.order.id }}</strong>
          <button class="link" @click="tab='map'">查看车辆与分项</button>
          <button v-if="s.pilot" class="link" @click="tab='evidence'">查看事件与计费证据</button>
        </div>
        <OrdersView v-if="tab==='orders'" local-read-only/>
        <FinanceView v-else local-read-only/>
      </div>
      <footer class="desk-foot">
        <span>仅本机数据 · 测试订单实扣为零</span>
        <span>最近有效上报 · {{ s.vehicle.point.longitude.toFixed(6) }}° E　{{ s.vehicle.point.latitude.toFixed(6) }}° N</span>
      </footer>
    </main>
    <div v-else-if="!lost" class="startup" role="status">正在连接本机运营后台…</div>
  </div>
</template>
