<script setup lang="ts">
import ParkingBadge from '@/components/ParkingBadge.vue';
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { api } from '@/api';
import { useVisiblePolling } from '@/composables/useVisiblePolling';
import { useAppStore } from '@/stores/app';
import type { OverviewSummary, VehicleStatus } from '@/types/domain';
import { money, orderStatusLabel, relativeFreshness, vehicleStatusLabel } from '@/utils/format';
import { useTelemetryClock } from '@/composables/useTelemetryClock';
import { batteryText, reportText, communicationState, communicationLabels } from '@/utils/telemetry';
import CategoryBreakdown from '@/components/CategoryBreakdown.vue';
import DataCategoryTag from '@/components/DataCategoryTag.vue';
import MetricCard from '@/components/MetricCard.vue';
import AppIcon from '@/components/AppIcon.vue';
import vehicleImage from '../../../omo-mini-program/pictures/dengdaiquche/car.png';

const emit = defineEmits<{ ready: [] }>();
const appStore = useAppStore();
const now = useTelemetryClock();
const router = useRouter();
const loading = ref(false);
const error = ref('');
const summary = ref<OverviewSummary | null>(null);
const vehicleStatuses: VehicleStatus[] = ['available', 'active', 'charging', 'offline', 'fault'];
let loadId = 0;
let inFlight = false;

const counts = computed(() => ({
  total: summary.value?.vehicles.total || 0,
  available: summary.value?.vehicles.available || 0,
  active: summary.value?.vehicles.active || 0,
  alerts: (summary.value?.vehicles.offline || 0) + (summary.value?.vehicles.fault || 0),
  waiting: summary.value?.orders.waitingPickup || 0,
  activeOrders: summary.value?.orders.active || 0,
  completed: summary.value?.orders.completedToday || 0,
}));

const activeVehicles = computed(() => summary.value?.activeVehicles || []);
const recentOrders = computed(() => summary.value?.recentOrders || []);


async function load(silent = false) {
  if (!appStore.scenicAreasLoaded || appStore.scenicError) return;
  if (silent && inFlight) return;
  inFlight = true;
  const id = ++loadId;
  const scope = appStore.selectedScenicAreaId;
  const category = appStore.dataCategory;
  if (!silent) loading.value = true;
  error.value = '';
  try {
    const result = await api.overview(scope, category);
    if (id !== loadId || scope !== appStore.selectedScenicAreaId || category !== appStore.dataCategory) return;
    summary.value = result;
    emit('ready');
  } catch (reason) {
    if (id === loadId) error.value = reason instanceof Error ? reason.message : '运营数据加载失败';
  } finally {
    if (id === loadId) { loading.value = false; inFlight = false; }
  }
}

watch(() => [appStore.selectedScenicAreaId, appStore.dataCategory, appStore.scenicAreas.length, appStore.scenicAreasLoaded], () => load(), { immediate: true });
useVisiblePolling(() => load(true), 15_000);
</script>

<template>
  <div class="overview-page" v-loading="loading">
    <el-alert v-if="error" :title="error" type="error" show-icon :closable="false"><template #icon><AppIcon name="x-circle" /></template><template #default><el-button link type="danger" @click="load()">重新加载</el-button></template></el-alert>
    <div class="overview-toolbar">
      <div class="overview-updated"><span>{{ summary?.updatedAt ? `${relativeFreshness(summary.updatedAt)}更新` : '等待数据' }}</span><i aria-hidden="true" /><span class="metric-scope-note">主指标 · 已核实业务</span></div>
      <el-button text aria-label="刷新总览" :loading="loading" @click="load()"><AppIcon name="refresh" />刷新</el-button>
      <el-button type="primary" @click="router.push('/map')"><AppIcon name="map-pin" />进入车辆地图</el-button>
    </div>
    <template v-if="summary">
      <section class="command-metrics" aria-label="运营概况">
        <MetricCard icon="vehicle" label="车辆总数" :value="counts.total" :note="`${counts.available} 可用 · ${counts.active} 行程中`" />
        <MetricCard icon="file-text" label="待处理订单" :value="counts.waiting + counts.activeOrders" :note="`${counts.waiting} 待取车 · ${counts.activeOrders} 进行中`" />
        <MetricCard icon="coin-stack" label="今日有效结算" :value="money(summary.finance.effectiveAmountCentsToday)" :note="`${summary.finance.settlementCountToday} 笔业务结算`" />
        <MetricCard icon="warning" label="业务离线 / 故障" :value="counts.alerts" :alert="Boolean(counts.alerts)"><template #note>{{ summary.health.incidentCount }} 个基础服务事件 <router-link to="/system">查看诊断</router-link></template></MetricCard>
      </section>
      <div class="overview-evidence-grid">
        <section v-if="summary.dataBreakdown" class="panel overview-sources">
          <CategoryBreakdown :totals="summary.dataBreakdown.vehicles" label="车辆" />
          <CategoryBreakdown :totals="summary.dataBreakdown.orders" label="订单" />
          <CategoryBreakdown :totals="summary.dataBreakdown.settlements" :amounts="summary.dataBreakdown.settlementAmounts" label="结算" />
        </section>
        <section class="panel communication-panel">
          <div class="panel-title"><h2><AppIcon name="chart" />全部车辆通信</h2><router-link to="/map">查看车辆<AppIcon name="arrow" /></router-link></div>
          <div v-if="summary.communication" class="communication-summary"><span>正常 <strong>{{ summary.communication.fresh }}</strong></span><span>延迟 <strong>{{ summary.communication.delayed }}</strong></span><span>离线 <strong>{{ summary.communication.offline }}</strong></span><span>未知 <strong>{{ summary.communication.unknown }}</strong></span></div>
          <p v-else class="muted-text">尚未取得通信统计</p>
        </section>
      </div>
      <div class="overview-grid">
        <section class="panel overview-fleet">
          <div class="panel-title"><h2><AppIcon name="vehicle" />已核实业务 · 行程中车辆</h2><router-link to="/map">车辆地图<AppIcon name="arrow" /></router-link></div>
          <div v-if="activeVehicles.length" class="active-fleet-list">
            <button v-for="vehicle in activeVehicles" :key="vehicle.id" @click="router.push('/map')">
              <img :src="vehicleImage" alt="" /><div class="active-fleet-identity"><strong>{{ vehicle.vehicleNo }}</strong><span><i class="dot is-active" />{{ vehicleStatusLabel[vehicle.status] }}</span><ParkingBadge :progress="vehicle.tripProgress" :now="now" /></div><div class="active-fleet-reading"><strong>{{ batteryText(vehicle) }}</strong><span :title="reportText(vehicle)">{{ communicationLabels[communicationState(vehicle, now)] }}</span></div><AppIcon name="arrow" />
            </button>
          </div>
          <div v-else class="command-empty workspace-empty"><span class="workspace-empty-graphic" aria-hidden="true"><AppIcon name="vehicle" /></span><span>暂无已核实业务行程中车辆</span></div>
          <div class="overview-progress"><h3>订单进度</h3><div class="journey-flow"><div><span>待取车</span><strong>{{ counts.waiting }}</strong></div><AppIcon name="arrow" /><div><span>进行中</span><strong>{{ counts.activeOrders }}</strong></div><AppIcon name="arrow" /><div><span>今日完成</span><strong>{{ counts.completed }}</strong></div></div></div>
        </section>
        <section class="panel overview-orders">
          <div class="panel-title"><h2><AppIcon name="file-text" />最近订单</h2><router-link to="/orders">全部订单<AppIcon name="arrow" /></router-link></div>
          <div v-if="recentOrders.length" class="compact-orders"><button v-for="order in recentOrders" :key="order.id" @click="router.push('/orders')"><div><strong>{{ order.orderNo }}</strong><div class="compact-order-meta"><DataCategoryTag :category="order.dataCategory" :reason="order.categoryReason" /><small>{{ order.vehicleNo }} · {{ order.userMasked }}</small></div></div><span :class="`order-state is-${order.status}`">{{ orderStatusLabel[order.status] }}<ParkingBadge :progress="order.tripProgress" :now="now" /></span><b>{{ money(order.effectiveAmountCents) }}</b></button></div>
          <div v-else class="command-empty workspace-empty">{{ appStore.dataCategory === 'business' ? '暂无已核实业务订单' : '当前分类暂无订单' }}</div>
        </section>
      </div>
      <section class="panel fleet-radar" :class="{ 'is-empty': !counts.total }">
        <div class="panel-title"><h2><AppIcon name="layers" />已核实业务车辆状态</h2><span>{{ counts.total }} 台车辆</span></div>
        <div v-if="counts.total" class="fleet-status-row"><div v-for="statusName in vehicleStatuses" :key="statusName" :class="`is-${statusName}`"><i /><span>{{ vehicleStatusLabel[statusName] }}</span><strong>{{ summary.vehicles[statusName] }}</strong></div></div>
      </section>
    </template>
  </div>
</template>
