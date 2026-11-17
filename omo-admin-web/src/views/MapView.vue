<script setup lang="ts">
import ParkingBadge from '@/components/ParkingBadge.vue';
import { totalParking, tripDistance } from '@/utils/trip-progress';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { api, isMockMode } from '@/api';
import { useLatestRequest, type RequestMode } from '@/composables/useLatestRequest';
import { useVisiblePolling } from '@/composables/useVisiblePolling';
import { useAppStore } from '@/stores/app';
import type { CategoryTotals, Vehicle, VehicleCommand, VehicleStatus } from '@/types/domain';
import { commandKeyLabel, commandStatusLabel, relativeFreshness, vehicleStatusLabel } from '@/utils/format';
import DataCategorySelect from '@/components/DataCategorySelect.vue';
import DataCategoryTag from '@/components/DataCategoryTag.vue';
import CategoryBreakdown from '@/components/CategoryBreakdown.vue';
import { emptyCategoryTotals } from '@/utils/data-category';
import { useTelemetryClock } from '@/composables/useTelemetryClock';
import { batteryText, speedText, reportText, communicationLabels, communicationState, hasPosition } from '@/utils/telemetry';
import AppIcon from '@/components/AppIcon.vue';
import PageDataState from '@/components/PageDataState.vue';
import TencentMap from '@/components/TencentMap.vue';
import VehicleControlDialog from '@/components/VehicleControlDialog.vue';
import VehicleStatusLegend from '@/components/VehicleStatusLegend.vue';
import vehicleImage from '../../../omo-mini-program/pictures/dengdaiquche/car.png';

const appStore = useAppStore();
const requestState = useLatestRequest(20_000);
const vehicles = ref<Vehicle[]>([]);
const now = useTelemetryClock();
const keyword = ref('');
const status = ref<VehicleStatus | 'alerts' | ''>('');
const selected = ref<Vehicle | null>(null);
const dockCollapsed = ref(false);
const detailOpen = ref(false);
const commandOpen = ref(false);
const recentCommands = ref<VehicleCommand[]>([]);
const selectedCommands = computed(() => recentCommands.value.filter(command => command.vehicleId === selected.value?.id));
const mapComponent = ref<InstanceType<typeof TencentMap>>();
const strip = ref<HTMLElement>();
const effectsEnabled = ref(true);
const reducedMotion = ref(window.matchMedia('(prefers-reduced-motion: reduce)').matches);
const motionEnabled = computed(() => effectsEnabled.value && !reducedMotion.value);
const effectVersion = ref(0);
const scenic = computed(() => appStore.selectedScenic);
const matched = computed(() => vehicles.value.filter(item => (
  (!status.value || (status.value === 'alerts' ? (['offline', 'fault'].includes(item.status) || communicationState(item, now.value) !== 'fresh') : item.status === status.value))
  && (!keyword.value || item.vehicleNo.toLowerCase().includes(keyword.value.toLowerCase()))
)));
const filtered = computed(() => matched.value.filter(item => appStore.dataCategory === 'all' || item.dataCategory === appStore.dataCategory));
const categoryTotals = computed(() => matched.value.reduce((totals, item) => { totals[item.dataCategory || 'unverified']++; return totals; }, emptyCategoryTotals() as CategoryTotals));
const selectedIndex = computed(() => filtered.value.findIndex(vehicle => vehicle.id === selected.value?.id));
const stats = computed(() => ({
  total: vehicles.value.length,
  available: vehicles.value.filter(vehicle => vehicle.status === 'available').length,
  active: vehicles.value.filter(vehicle => vehicle.status === 'active').length,
  alerts: vehicles.value.filter(vehicle => ['offline', 'fault'].includes(vehicle.status) || communicationState(vehicle, now.value) !== 'fresh').length,
}));
const updatedText = computed(() => {
  void requestState.isStale.value;
  return requestState.lastSuccessAt.value ? relativeFreshness(requestState.lastSuccessAt.value) : '尚未更新';
});

// Preserve the investigation when the operator opens diagnostics or another module.
let restoredVehicleId = '';
let restoredDetailOpen = false;
function saveViewState(scenicAreaId: string) {
  if (!scenicAreaId || scenicAreaId === 'all') return;
  try {
    sessionStorage.setItem(`omo-patrol-view:${scenicAreaId}`, JSON.stringify({ keyword: keyword.value, status: status.value, vehicleId: selected.value?.id || '', detailOpen: detailOpen.value, dockCollapsed: dockCollapsed.value, effectsEnabled: effectsEnabled.value, dataCategory: appStore.dataCategory }));
  } catch { /* Storage availability does not gate vehicle operations. */ }
}
function restoreViewState(scenicAreaId: string) {
  try {
    const state = JSON.parse(sessionStorage.getItem(`omo-patrol-view:${scenicAreaId}`) || '{}');
    keyword.value = typeof state.keyword === 'string' ? state.keyword : '';
    status.value = ['', 'alerts', 'available', 'active', 'charging', 'offline', 'fault'].includes(state.status) ? state.status : '';
    restoredVehicleId = typeof state.vehicleId === 'string' ? state.vehicleId : '';
    restoredDetailOpen = state.detailOpen === true;
    dockCollapsed.value = state.dockCollapsed === true;
    effectsEnabled.value = state.effectsEnabled !== false;
    if (['all', 'business', 'test', 'acceptance', 'unverified'].includes(state.dataCategory)) appStore.selectDataCategory(state.dataCategory);
  } catch {
    keyword.value = ''; status.value = ''; restoredVehicleId = ''; restoredDetailOpen = false; dockCollapsed.value = false;
  }
}

async function revealSelection(focus = false, animate = true) {
  await nextTick();
  const card = Array.from(strip.value?.querySelectorAll<HTMLButtonElement>('[data-vehicle-select]') || [])
    .find(element => element.dataset.vehicleSelect === selected.value?.id);
  if (card && strip.value) {
    const viewport = strip.value;
    const item = card.closest<HTMLElement>('.patrol-card')!;
    const left = selectedIndex.value === 0 ? 0 : selectedIndex.value === filtered.value.length - 1 ? viewport.scrollWidth - viewport.clientWidth : viewport.scrollLeft + item.getBoundingClientRect().left - viewport.getBoundingClientRect().left - (viewport.clientWidth - item.offsetWidth) / 2;
    viewport.scrollTo({ left: Math.max(0, left), behavior: motionEnabled.value && animate ? 'smooth' : 'instant' });
  }
  if (focus) card?.focus({ preventScroll: true });
}
function settleCard(event: TransitionEvent) {
  if (event.propertyName === 'flex-basis' && (event.target as HTMLElement).classList.contains('is-selected')) void revealSelection(false, false);
}
function selectVehicle(vehicle: Vehicle, focus = false) {
  const unchanged = selected.value?.id === vehicle.id;
  selected.value = vehicle;
  dockCollapsed.value = false;
  detailOpen.value = false;
  commandOpen.value = false;
  effectVersion.value++;
  if (unchanged) mapComponent.value?.focusVehicle(vehicle);
  void revealSelection(focus);
}
function moveSelection(delta: number, focus = false) {
  const nextIndex = Math.max(0, Math.min(filtered.value.length - 1, selectedIndex.value + delta));
  const vehicle = filtered.value[nextIndex];
  if (vehicle && nextIndex !== selectedIndex.value) selectVehicle(vehicle, focus);
}
function onStripKey(event: KeyboardEvent) {
  if (event.altKey || event.metaKey || event.ctrlKey || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  if (event.key === 'Home' || event.key === 'End') {
    const vehicle = event.key === 'Home' ? filtered.value[0] : filtered.value.at(-1);
    if (vehicle) selectVehicle(vehicle, true);
  } else moveSelection(event.key === 'ArrowLeft' ? -1 : 1, true);
}
function focusSelected() {
  if (selected.value) mapComponent.value?.focusVehicle(selected.value);
  effectVersion.value++;
}
watch(filtered, items => {
  if (!selected.value || !items.some(item => item.id === selected.value?.id)) {
    selected.value = items[0] || null;
    detailOpen.value = false;
    commandOpen.value = false;
    void revealSelection();
  }
});

async function load(mode: RequestMode = 'manual') {
  const scenicAreaId = appStore.selectedScenicAreaId;
  if (scenicAreaId === 'all' || requestState.initialLoading.value || requestState.refreshing.value) return;
  const result = await requestState.run(() => api.mapVehicles(scenicAreaId), mode);
  if (!result.accepted || !result.data || scenicAreaId !== appStore.selectedScenicAreaId) return;
  const selectedId = selected.value?.id || restoredVehicleId;
  vehicles.value = result.data;
  selected.value = vehicles.value.find(item => item.id === selectedId) || null;
  if (restoredVehicleId) {
    detailOpen.value = Boolean(selected.value && restoredDetailOpen);
    restoredVehicleId = ''; restoredDetailOpen = false;
  }
  // Background telemetry is quiet. Only entry and explicit refresh replay the light treatment.
  if (mode !== 'poll') effectVersion.value++;
}
let commandTimer: ReturnType<typeof setTimeout> | undefined;
async function commandSent(command: VehicleCommand) {
  recentCommands.value = [command, ...recentCommands.value];
  const scenicAreaId = appStore.selectedScenicAreaId;
  clearTimeout(commandTimer);
  commandTimer = setTimeout(async () => {
    const commands = await api.vehicleCommands(scenicAreaId).catch(() => null);
    if (commands && scenicAreaId === appStore.selectedScenicAreaId) recentCommands.value = commands;
  }, 1_100);
}
watch(() => appStore.selectedScenicAreaId, (scenicAreaId, previousScenicAreaId) => {
  if (previousScenicAreaId) saveViewState(previousScenicAreaId);
  selected.value = null; detailOpen.value = false; commandOpen.value = false;
  vehicles.value = []; recentCommands.value = [];
  restoreViewState(scenicAreaId);
  clearTimeout(commandTimer);
  requestState.reset();
  void load('initial');
}, { immediate: true });
useVisiblePolling(() => load('poll'), 5_000);
const mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
function updateMotionPreference(event: MediaQueryListEvent) { reducedMotion.value = event.matches; }
onMounted(() => mediaQuery.addEventListener('change', updateMotionPreference));
onBeforeUnmount(() => { saveViewState(appStore.selectedScenicAreaId); clearTimeout(commandTimer); mediaQuery.removeEventListener('change', updateMotionPreference); });
</script>

<template>
  <PageDataState :initial-loading="requestState.initialLoading.value" :has-data="requestState.hasData.value" :error="requestState.error.value" :stale="requestState.isStale.value" :last-success-at="requestState.lastSuccessAt.value" @retry="load('manual')">
    <div class="fleet-map-page" :class="{ 'motion-enabled': motionEnabled, 'dock-collapsed': dockCollapsed, 'detail-expanded': detailOpen && selected, 'has-map-notice': Boolean(requestState.error.value) || requestState.isStale.value }">
      <div class="fleet-summary">
        <div class="fleet-counts" aria-label="车队概况">
          <span>全部 <strong>{{ stats.total }}</strong></span>
          <span><i class="dot is-available" />可用 <strong>{{ stats.available }}</strong></span>
          <span><i class="dot is-active" />行程中 <strong>{{ stats.active }}</strong></span>
          <button :class="{ 'has-alert': stats.alerts }" :aria-label="`查看异常车辆（${stats.alerts}台）`" :aria-pressed="status === 'alerts'" title="查看通信异常或业务故障车辆" @click="keyword = ''; status = status === 'alerts' ? '' : 'alerts'">通信/故障 <strong>{{ stats.alerts }}</strong><AppIcon name="arrow" /></button>
        </div>
        <div class="fleet-freshness"><span>列表 {{ updatedText }}更新</span><router-link v-if="appStore.health && appStore.health.level !== 'healthy'" class="fleet-health" to="/system"><AppIcon name="warning" />{{ appStore.health.level === 'critical' ? '服务异常' : '服务待检查' }}</router-link></div>
      </div>
      <el-empty v-if="appStore.scenicAreasLoaded && !scenic" class="fleet-no-scenic" description="暂无可用场地"><el-button @click="appStore.loadScenicAreas">重新加载</el-button></el-empty>
      <section v-if="scenic" class="fleet-workspace patrol-workspace" :class="{ 'dock-collapsed': dockCollapsed, 'detail-expanded': detailOpen }">
        <div class="fleet-map-stage">
          <TencentMap :key="scenic.id" ref="mapComponent" :scenic="scenic" :vehicles="filtered" :selected-vehicle-id="selected?.id" :motion-enabled="motionEnabled" :effect-version="effectVersion" :now="now" @select="selectVehicle" />
          <div class="fleet-map-toolbar"><DataCategorySelect />
            <el-input v-model="keyword" aria-label="搜索车辆编号" placeholder="搜索车辆" clearable><template #prefix><AppIcon name="search" /></template></el-input>
            <el-select v-model="status" aria-label="筛选车辆状态" placeholder="全部状态" clearable><el-option label="通信/故障" value="alerts" /><el-option v-for="item in ['available','active','charging','offline','fault']" :key="item" :label="vehicleStatusLabel[item]" :value="item" /></el-select>
            <el-button circle aria-label="刷新" :loading="requestState.refreshing.value" :disabled="requestState.initialLoading.value" @click="load('manual')"><AppIcon v-if="!requestState.refreshing.value" name="refresh" /></el-button>
          </div>
          <div class="fleet-map-tools">
            <button class="map-tool" aria-label="回到场地" :disabled="!mapComponent?.ready" :title="mapComponent?.ready ? '回到场地' : '底图连接后可定位'" @click="mapComponent?.recenter(); effectVersion++"><AppIcon name="locate" /></button>
            <button class="map-tool" :aria-label="dockCollapsed ? '展开车辆带' : '收起车辆带'" :aria-expanded="!dockCollapsed" aria-controls="patrol-dock" :title="dockCollapsed ? '展开车辆带' : '收起车辆带'" @click="dockCollapsed = !dockCollapsed"><AppIcon name="list" /></button>
            <button class="map-tool effect-toggle" :aria-label="effectsEnabled ? '关闭特效' : '开启特效'" :aria-pressed="effectsEnabled" :title="effectsEnabled ? '关闭特效' : '开启特效'" @click="effectsEnabled = !effectsEnabled"><AppIcon name="bolt" /></button>
          </div>
          <div class="fleet-map-legend"><VehicleStatusLegend /></div>
        </div>

        <section v-show="!dockCollapsed" id="patrol-dock" class="patrol-dock" aria-label="巡车工作席">
          <CategoryBreakdown :totals="categoryTotals" label="车辆" />
          <span class="patrol-position" role="status" aria-label="当前车辆序号">{{ filtered.length ? `${selectedIndex + 1} / ${filtered.length}` : '0 / 0' }}</span>
          <div class="patrol-dock-body">
            <button class="patrol-step" aria-label="上一辆车" :disabled="selectedIndex <= 0" @click="moveSelection(-1)"><AppIcon name="back" /></button>
            <div ref="strip" class="patrol-strip" aria-label="车辆列表，可用左右方向键切换" @keydown="onStripKey">
              <article v-for="vehicle in filtered" :key="vehicle.id" class="patrol-card" :class="[{ 'is-selected': selected?.id === vehicle.id }, `communication-${communicationState(vehicle, now)}`]" :data-vehicle-id="vehicle.id" @transitionend="settleCard">
                <button class="patrol-card-select vehicle-list-item" :aria-label="`查看车辆 ${vehicle.vehicleNo}`" :aria-pressed="selected?.id === vehicle.id" :data-vehicle-select="vehicle.id" @click="selectVehicle(vehicle)">
                  <img class="patrol-car-photo" :src="vehicleImage" alt="" />
                  <span class="patrol-card-identity"><strong>{{ vehicle.vehicleNo }}</strong><DataCategoryTag :category="vehicle.dataCategory" :reason="vehicle.categoryReason" /><span class="patrol-status" :class="`status-${vehicle.status}`"><i :class="`dot is-${vehicle.status}`" />{{ vehicleStatusLabel[vehicle.status] }}</span></span>
                </button>
                <div class="patrol-communication" :class="`communication-${communicationState(vehicle, now)}`"><ParkingBadge :progress="vehicle.tripProgress" :now="now" /><span>{{ communicationLabels[communicationState(vehicle, now)] }}</span><small :title="reportText(vehicle)">{{ reportText(vehicle) }}</small><small v-if="!hasPosition(vehicle)">缺少定位</small></div>
                <button v-if="selected?.id === vehicle.id" class="patrol-detail-toggle" :aria-label="detailOpen ? '收起详情' : '车辆详情'" :title="detailOpen ? '收起详情' : '车辆详情'" :aria-expanded="detailOpen" aria-controls="patrol-detail" @click="detailOpen = !detailOpen"><AppIcon :name="detailOpen ? 'chevron-down' : 'chevron-up'" /></button>
                <div class="patrol-card-footer">
                  <span class="patrol-battery"><span class="battery-glyph" :class="{ 'battery-low': vehicle.batteryPercent < 20 }"><i :style="{ width: `${Number.isFinite(vehicle.batteryPercent) ? Math.max(0, Math.min(100, vehicle.batteryPercent)) : 0}%` }" /></span>{{ batteryText(vehicle) }}</span>
                  <span v-if="vehicle.tripProgress" class="patrol-trip-distance" title="本次行程里程">{{ tripDistance(vehicle.tripProgress) }}</span><span v-if="selected?.id === vehicle.id" class="patrol-speed">{{ speedText(vehicle) }}</span>
                  <button v-if="selected?.id === vehicle.id" class="patrol-locate" :title="reportText(vehicle)" :disabled="!hasPosition(vehicle)" @click="focusSelected">{{ communicationState(vehicle, now) !== 'fresh' ? '查看上报位置' : '查看位置' }}</button>
                </div>
              </article>
              <div v-if="!filtered.length" class="patrol-empty"><AppIcon name="vehicle" /><span>{{ vehicles.length ? '没有匹配车辆' : '暂无车辆' }}</span><el-button v-if="keyword || status || appStore.dataCategory !== 'all'" text @click="keyword = ''; status = ''; appStore.selectDataCategory('all')">清除筛选</el-button><el-button v-else text @click="load('manual')">刷新</el-button></div>
            </div>
            <button class="patrol-step" aria-label="下一辆车" :disabled="!filtered.length || selectedIndex >= filtered.length - 1" @click="moveSelection(1)"><AppIcon class="next-arrow" name="back" /></button>
          </div>
          <div class="patrol-detail-wrap" :class="{ open: detailOpen && selected }"><div>
            <section v-if="selected" id="patrol-detail" class="patrol-detail" aria-label="车辆详情" :inert="!detailOpen">
              <p class="source-detail"><DataCategoryTag :category="selected.dataCategory" />{{ selected.categoryReason }}</p><dl><div><dt>当前订单</dt><dd>{{ selected.activeOrderId || '无' }}</dd></div><div><dt>车辆状态</dt><dd>{{ vehicleStatusLabel[selected.status] }}<span v-if="selected.status === 'fault'" class="patrol-missing-diagnostic" title="故障原因需现场核查">未提供故障详情</span><router-link v-if="selected.status === 'fault'" class="patrol-fault-next" to="/system" title="查看通信与心跳状态；车辆故障原因需现场核查">查看网关与心跳<AppIcon name="arrow" /></router-link></dd></div><div v-if="selected.tripProgress"><dt>行程里程</dt><dd>{{ tripDistance(selected.tripProgress) }}</dd></div><div v-if="selected.tripProgress"><dt>停车状态</dt><dd><ParkingBadge :progress="selected.tripProgress" :now="now" /><span v-if="selected.tripProgress.isTempParking !== true">{{ selected.tripProgress.isTempParking === false ? '未停车' : '未知' }}</span></dd></div><div v-if="selected.tripProgress"><dt>累计停车</dt><dd>{{ totalParking(selected.tripProgress, now) }}</dd></div><div><dt>通信状态</dt><dd>{{ communicationLabels[communicationState(selected, now)] }}</dd></div><div><dt>最近上报</dt><dd>{{ reportText(selected) }}</dd></div><div v-if="isMockMode" class="patrol-detail-actions"><el-button class="patrol-control" @click="commandOpen = true"><AppIcon name="settings" />模拟控制</el-button></div></dl>
              <p v-if="!hasPosition(selected)" class="muted-text">缺少有效定位，暂时无法在地图显示</p><details v-else class="patrol-coordinates"><summary>坐标信息</summary><p>GCJ-02：{{ selected.positionGcj02.longitude.toFixed(6) }}, {{ selected.positionGcj02.latitude.toFixed(6) }}</p><p>WGS84：{{ selected.positionWgs84.longitude.toFixed(6) }}, {{ selected.positionWgs84.latitude.toFixed(6) }}</p></details>
              <div v-if="isMockMode && selectedCommands.length" class="patrol-recent"><span>最近模拟指令</span><span v-for="command in selectedCommands.slice(0, 2)" :key="command.id">{{ commandKeyLabel[command.commandKey] || command.commandKey }} · {{ commandStatusLabel[command.status] }}</span></div>
            </section>
          </div></div>
        </section>
      </section>
    </div>
  </PageDataState>
  <VehicleControlDialog v-model="commandOpen" :vehicle="selected" @sent="commandSent" />
</template>
