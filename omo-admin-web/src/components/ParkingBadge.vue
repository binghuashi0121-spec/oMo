<script setup lang="ts">
import type { TripProgress } from '@/types/domain';
import { parkingActive, parkingElapsed } from '@/utils/trip-progress';
defineProps<{ progress?: TripProgress; now: number }>();
</script>
<template><span v-if="parkingActive(progress)" class="parking-badge">临时停车 <span>{{ parkingElapsed(progress, now) }}</span></span></template>
<style scoped>
.parking-badge { display: inline-flex; flex-wrap: wrap; gap: 4px; align-items: center; color: #1763af; background: #edf5ff; border-radius: 5px; padding: 2px 5px; font-size: 11px; line-height: 1.5; font-weight: 500; }
.parking-badge span { font-variant-numeric: tabular-nums; white-space: nowrap; }
</style>
