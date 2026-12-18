<script setup>
import { ref } from 'vue';
import { duration, dateTime } from './client.js';
import Icon from '@/components/AppIcon.vue';
defineProps({s:Object, disabled:Boolean});
const emit=defineEmits(['command']);
const step=ref(120);
function jump(seconds) {emit('command','step',{ms:seconds*1000});}
function clock(paused,rate){emit('command','clock',{paused,rate});}
</script>
<template>
  <section class="sheet sim-clock" aria-label="模拟时间">
    <div class="clock-readout">
      <Icon name="clock"/>
      <div><small>{{ s.paused?'时间已暂停':'模拟时间运行中' }}</small><time :title="'模拟钟 '+dateTime(s.now)" id="elapsed">{{ duration(s.elapsed) }}</time></div>
    </div>
    <span class="muted" v-if="s.pilot">手动推进 · 三端同步</span>
    <button v-else class="btn clock-switch" id="clock" :disabled="disabled" @click="clock(!s.paused,s.rate)">
      <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true"><path :d="s.paused?'M3 1 15 8 3 15Z':'M3 1h4v14H3ZM10 1h4v14h-4Z'"/></svg>
      {{ s.paused?'运行时间':'暂停时间' }}
    </button>
    <div v-if="!s.pilot" class="toggle rates" aria-label="时间倍率">
      <button v-for="n in [1,2,5,10,30,60]" :key="n" :aria-pressed="n===s.rate" :disabled="disabled" @click="clock(s.paused,n)">{{ n }}×</button>
    </div>
    <form class="jump" @submit.prevent="jump(step)">
      <fieldset :disabled="disabled || !s.paused">
        <button type="button" class="btn" v-for="[n,label] in s.pilot?[[1,'1 秒'],[120,'2 分钟'],[360,'6 分钟'],[900,'15 分钟']]:[[1,'1 秒'],[60,'1 分钟'],[300,'5 分钟']]" :key="n" :id="'jump-'+n" @click="jump(n)">+{{ label }}</button>
        <label><input id="step-seconds" type="number" v-model.number="step" min="1" max="3600" step="1" required aria-label="自定义秒数">秒</label>
        <button class="btn" id="step" type="submit" :title="s.paused?'每次推进 1 至 3600 秒':'请先暂停模拟时间'">推进</button>
      </fieldset>
    </form>
  </section>
</template>
