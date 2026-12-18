<script setup>
import { computed } from 'vue';
import { duration, phaseNames, price } from './client.js';
import Icon from '@/components/AppIcon.vue';
const props=defineProps({s:Object});
const order=computed(()=>props.s.order);
const fee=computed(()=>order.value?.fee);
</script>
<template>
  <section class="sheet fare" aria-label="订单与费用">
    <header class="sheet-heading">
      <h2><Icon name="receipt"/>{{ s.occupied?'当前订单':order?'最近订单':'订单与费用' }}</h2>
      <span v-if="order" class="orderno" id="order-number">{{ order.id }}</span>
      <span :class="['phase',order?.phase]" id="phase">{{ order?phaseNames[order.phase]:'尚未取车' }}</span>
    </header>
    <div v-if="fee" class="fare-lines">
      <div><span>时长费</span><strong id="fee-time">{{ price(fee.time) }}</strong><small>{{ duration(fee.durationMs) }}</small></div>
      <div><span>里程费</span><strong id="fee-distance">{{ price(fee.distance) }}</strong><small id="trip-km">{{ (fee.meters/1000).toFixed(3) }} km</small></div>
      <div><span>临停费</span><strong id="fee-parking">{{ price(fee.parking) }}</strong><small id="parking-duration">{{ order.sessions.length }} 次 · {{ duration(fee.parkingMs) }}</small></div>
      <div><span>{{ order.settlement?'模拟结算':order.review?'停费时金额':'当前预估' }}</span><strong id="total">{{ price(fee.total) }}</strong><small id="paid">实扣 {{ price(fee.paid) }}</small></div>
    </div>
    <div v-else class="fare-idle">
      <strong>{{ order?.phase==='waiting'?'等待游客确认上车':'等待游客取车' }}</strong>
      <span>请在微信开发者工具中{{ order?.phase==='waiting'?'点击「确认上车」，开始计时。':'填入车号并确认用车。' }}</span>
    </div>
    <details v-if="order?.sessions.length" class="parking-log">
      <summary>临停明细 · 每次前 5 分钟免费</summary>
      <div v-for="(part,i) in order.sessions" :key="i"><span>第 {{ i+1 }} 次</span>
        <span>行程第 {{ duration(part.startAt-order.startAt) }} 开始</span>
        <span>{{ part.endAt==null?'计时中':'已结束' }} · {{ duration((part.endAt??s.now)-part.startAt) }}</span></div>
    </details>
  </section>
</template>
