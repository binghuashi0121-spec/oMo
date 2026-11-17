<script setup lang="ts">
import type { DataCategory } from '@/types/domain';
import { categoryLabels } from '@/utils/data-category';
defineProps<{ category?: DataCategory; reason?: string }>();
</script>
<template>
  <span class="data-category-tag" :class="`category-${category || 'unverified'}`" :title="reason">{{ categoryLabels[category || 'unverified'] }}</span>
</template>
