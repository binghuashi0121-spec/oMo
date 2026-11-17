<script setup lang="ts">
import { useAppStore } from '@/stores/app';
import { categories, categoryLabels } from '@/utils/data-category';
const app = useAppStore();
</script>
<template>
  <el-select :model-value="app.dataCategory" class="category-select" aria-label="数据分类" @change="app.selectDataCategory">
    <el-option label="全部分类" value="all" />
    <el-option v-for="category in categories" :key="category" :label="categoryLabels[category]" :value="category" />
  </el-select>
</template>
