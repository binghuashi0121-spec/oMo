<script setup>
import {computed,ref} from 'vue';
import {duration} from './client.js';
import Icon from '@/components/AppIcon.vue';
const props=defineProps({s:Object});
const compact=ref(true);
const list=computed(()=>props.s.events.slice(0,compact.value?4:100));
</script>
<template>
  <section class="sheet log">
    <header class="sheet-heading"><h2><Icon name="list"/>事件记录</h2>
      <button v-if="s.events.length>4" class="link" :aria-expanded="!compact" @click="compact=!compact">{{ compact?'查看最近 '+s.events.length+' 条':'收起' }}</button>
      <span v-else class="muted">最新在前</span>
    </header>
    <ol :class="{expanded:!compact}">
      <li v-for="(event,i) in list" :key="s.events.length-i">
        <time>{{ duration(event.at-s.now+s.elapsed) }}</time>
        <strong :title="event.order||''">{{ event.label }}</strong><span>{{ event.detail }}</span>
      </li>
    </ol>
  </section>
</template>
