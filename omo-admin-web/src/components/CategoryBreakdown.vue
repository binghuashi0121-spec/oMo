<script setup lang="ts">
import type { CategoryTotals } from '@/types/domain';
import { categories, categoryLabels } from '@/utils/data-category';
import { useAppStore } from '@/stores/app';
import { money } from '@/utils/format';
defineProps<{ totals?: CategoryTotals; amounts?: CategoryTotals; label?: string }>();
const app = useAppStore();
</script>
<template>
  <div v-if="totals" class="category-breakdown" :aria-label="label || '分类汇总'">
    <span v-if="label" class="category-breakdown-label">{{ label }}</span>
    <button v-for="category in categories" :key="category" :class="{ selected: app.dataCategory === category }" :aria-pressed="app.dataCategory === category" @click="app.selectDataCategory(app.dataCategory === category ? 'all' : category)">
      <i :class="`category-${category}`" /><span>{{ categoryLabels[category] }}</span><strong>{{ totals[category] }}</strong><small v-if="amounts">{{ money(amounts[category]) }}</small>
    </button>
  </div>
</template>
