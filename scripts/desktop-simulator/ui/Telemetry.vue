<script setup>
import { dateTime } from './client.js';
import {computed} from 'vue';
const props=defineProps({s:Object});
const v=computed(()=>props.s.vehicle);
</script>
<template>
  <dl class="telemetry">
    <div><dt>当前车速</dt><dd id="speed">{{ v.speed.toFixed(1) }} <small>km/h</small></dd></div>
    <div><dt>本场里程</dt><dd id="odometer">{{ (v.meters/1000).toFixed(3) }} <small>km</small></dd></div>
    <div><dt>电量</dt><dd :class="{warn:v.battery<=10}">{{ v.battery.toFixed(1) }}<small> %</small></dd></div>
    <div><dt>上次有效心跳</dt><dd :class="{warn:s.now-s.last.at>6000}" id="heartbeat">{{ dateTime(s.last.at) }} <small>{{ ((s.now-s.last.at)/1000).toFixed(1) }} 秒前</small></dd></div>
  </dl>
</template>
