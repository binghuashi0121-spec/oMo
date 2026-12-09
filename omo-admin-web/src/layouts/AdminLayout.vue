<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessageBox } from 'element-plus';
import { useAppStore } from '@/stores/app';
import { useAuthStore } from '@/stores/auth';
import AppIcon from '@/components/AppIcon.vue';
import DataCategorySelect from '@/components/DataCategorySelect.vue';
import SystemStatusBar from '@/components/SystemStatusBar.vue';
import brandLogo from '@/assets/brand/oMo_logo.png';

const appStore = useAppStore();
const authStore = useAuthStore();
const route = useRoute();
const router = useRouter();
let timer: number | undefined;
let entryTimer: number | undefined;
const visitedPages = new Set<string>();
const pageArriving = ref(false);
watch(() => route.name, value => {
  const name = String(value || '');
  window.clearTimeout(entryTimer);
  pageArriving.value = name !== 'map' && !visitedPages.has(name);
  visitedPages.add(name);
  entryTimer = undefined;
}, { immediate: true });
function pageReady() {
  if (!pageArriving.value || entryTimer) return;
  entryTimer = window.setTimeout(() => { pageArriving.value = false; }, 600);
}
const isMap = computed(() => route.name === 'map');
const isHistoricalOrders = computed(() => route.name === 'historical-orders');
const canViewHistoricalOrders = computed(() => authStore.user?.role === 'super_admin' && !authStore.user.mustChangePassword);
const scenicOptions = computed(() => isMap.value ? appStore.scenicAreas : [{ id: 'all', name: '全部场地' } as any, ...appStore.scenicAreas]);

watch(isMap, (value) => {
  if (value && appStore.selectedScenicAreaId === 'all') appStore.selectScenicArea(appStore.scenicAreas[0]?.id || 'all');
});
watch(() => [appStore.selectedScenicAreaId, appStore.dataCategory], () => {
  if (appStore.scenicAreas.length) void appStore.refreshHealth().catch(() => undefined);
});

async function logout() {
  await ElMessageBox.confirm('确认退出管理后台？', '退出登录', { confirmButtonText: '退出', cancelButtonText: '取消', customClass: 'workspace-overlay workspace-confirm' });
  await authStore.logout();
  await router.replace('/login');
}

async function loadWorkspace() {
  try {
    await appStore.loadScenicAreas();
    if (isMap.value && appStore.selectedScenicAreaId === 'all') appStore.selectScenicArea(appStore.scenicAreas[0]?.id || 'all');
    await appStore.refreshHealth();
  } catch { /* The page exposes the store's load error and retry action. */ }
}

onMounted(async () => {
  await loadWorkspace();
  timer = window.setInterval(() => {
    if (document.visibilityState === 'visible' && !appStore.healthRefreshing) void appStore.refreshHealth().catch(() => undefined);
  }, 30_000);
});
onBeforeUnmount(() => { if (timer) window.clearInterval(timer); window.clearTimeout(entryTimer); });
</script>

<template>
  <div class="admin-shell navigation-unified" :class="{ 'map-redesign': isMap, 'content-redesign': !isMap }">
    <aside class="sidebar">
      <div class="brand">
        <div class="brand-mark"><img class="brand-logo" :src="brandLogo" alt="oMo共享车" width="132" height="46" /></div>
      </div>
      <el-menu :default-active="route.path" router class="nav-menu">
        <el-menu-item index="/overview"><AppIcon name="overview" /><span>运营总览</span></el-menu-item>
        <el-menu-item index="/map"><AppIcon name="map-pin" /><span>车辆地图</span></el-menu-item>
        <el-menu-item index="/orders"><AppIcon name="file-text" /><span>订单管理</span></el-menu-item>
        <el-menu-item v-if="canViewHistoricalOrders" index="/historical-orders"><AppIcon name="file-text" /><span>历史订单</span></el-menu-item>
        <el-menu-item index="/finance"><AppIcon name="chart" /><span>财务中心</span></el-menu-item>
        <el-menu-item index="/system"><AppIcon name="monitor" /><span>系统诊断</span></el-menu-item>
      </el-menu>
      <div class="sidebar-foot">
        <button class="user-button" aria-label="退出登录" @click="logout"><AppIcon name="user" /><span :title="authStore.user?.displayName">{{ authStore.user?.displayName }}</span><AppIcon name="arrow" /></button>
      </div>
    </aside>
    <section class="main-column">
      <header class="topbar">
        <div v-if="isMap" class="page-heading"><h1>{{ route.meta.title }}</h1></div>
        <div v-else class="workspace-heading"><span class="workspace-stripes" aria-hidden="true"><i /><i /></span><span class="workspace-brand">景区运营工作台</span><span class="workspace-heading-divider" aria-hidden="true" /><h1>{{ route.meta.title }}</h1></div>
        <div v-if="!isHistoricalOrders" class="topbar-actions"><DataCategorySelect v-if="!isMap" />
          <div class="scope-control"><el-select aria-label="运营场地" :model-value="appStore.selectedScenicAreaId" style="width: 205px" @change="appStore.selectScenicArea">
            <el-option v-for="item in scenicOptions" :key="item.id" :label="item.name" :value="item.id">
              <span>{{ item.name }}</span><el-tag v-if="item.isDemo" size="small" type="warning" class="option-tag">测试</el-tag>
            </el-option>
          </el-select></div>

        </div>
      </header>
      <SystemStatusBar v-if="!isMap && !isHistoricalOrders && route.name !== 'system'" :health="appStore.health" :refreshing="appStore.healthRefreshing" @refresh="appStore.refreshHealth" />
      <main class="page-content" :class="`page-${String(route.name || '')}`"><el-alert v-if="appStore.scenicError && !isHistoricalOrders" :title="appStore.scenicError" type="error" :closable="false"><template #default><el-button link type="danger" @click="loadWorkspace">重新加载</el-button></template></el-alert><router-view v-slot="{ Component, route: viewRoute }"><Transition name="route-arrive" mode="out-in"><div :key="viewRoute.name" class="route-panel" :class="{ 'workspace-arrive': pageArriving }"><component :is="Component" @ready="pageReady" /></div></Transition></router-view></main>
    </section>
  </div>
</template>
