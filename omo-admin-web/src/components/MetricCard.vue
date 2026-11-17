<script setup lang="ts">
import AppIcon from '@/components/AppIcon.vue';
import type { AppIconName } from '@/icons/registry';

withDefaults(defineProps<{
  icon: AppIconName;
  tone?: 'orange' | 'green' | 'blue' | 'red';
  label: string;
  value: string | number;
  note?: string;
  alert?: boolean;
}>(), { tone: 'orange', alert: false });
</script>

<template>
  <article class="metric-card" :class="[{ alert }, `tone-${tone}`]">
    <div class="metric-icon" aria-hidden="true"><AppIcon :name="icon" /></div>
    <div class="metric-content"><span>{{ label }}</span><strong>{{ value }}</strong><small v-if="note || $slots.note"><slot name="note">{{ note }}</slot></small></div>
  </article>
</template>
