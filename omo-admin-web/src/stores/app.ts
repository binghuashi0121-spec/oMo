import { computed, ref } from 'vue';
import { defineStore } from 'pinia';
import { api } from '@/api';
import { setScenicContext } from '@/api/client';
import type { DataCategoryFilter, ScenicArea, SystemHealth } from '@/types/domain';

const STORAGE_KEY = 'omo-admin-scenic-scope';

export const useAppStore = defineStore('app', () => {
  const scenicAreas = ref<ScenicArea[]>([]);
  const scenicAreasLoaded = ref(false);
  const scenicError = ref('');
  const selectedScenicAreaId = ref(localStorage.getItem(STORAGE_KEY) || 'tianmashan');
  setScenicContext(selectedScenicAreaId.value);
  const dataCategory = ref<DataCategoryFilter>('all');
  function selectDataCategory(value: DataCategoryFilter) { dataCategory.value = value; }
  const health = ref<SystemHealth | null>(null);
  const healthRefreshing = ref(false);
  let healthRequestId = 0;
  const selectedScenic = computed(() => scenicAreas.value.find((item) => item.id === selectedScenicAreaId.value));

  async function loadScenicAreas() {
    scenicError.value = '';
    try {
      scenicAreas.value = await api.scenicAreas();
      if (selectedScenicAreaId.value !== 'all' && !selectedScenic.value) selectScenicArea(scenicAreas.value[0]?.id || 'all');
      scenicAreasLoaded.value = true;
    } catch (error) {
      scenicError.value = error instanceof Error ? error.message : '景区数据读取失败';
      throw error;
    }
  }
  function selectScenicArea(id: string) { selectedScenicAreaId.value = id; localStorage.setItem(STORAGE_KEY, id); setScenicContext(id); }
  async function refreshHealth() {
    const requestId = ++healthRequestId;
    const scenicAreaId = selectedScenicAreaId.value;
    const category = dataCategory.value;
    healthRefreshing.value = true;
    try {
      const result = await api.systemHealth(scenicAreaId, category);
      if (requestId === healthRequestId && scenicAreaId === selectedScenicAreaId.value && category === dataCategory.value) health.value = result;
      return result;
    } finally {
      if (requestId === healthRequestId) healthRefreshing.value = false;
    }
  }

  return { dataCategory, selectDataCategory, scenicAreas, scenicAreasLoaded, scenicError, selectedScenicAreaId, selectedScenic, health, healthRefreshing, loadScenicAreas, selectScenicArea, refreshHealth };
});
