<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { parkingActive, parkingElapsed } from '@/utils/trip-progress';
import AppIcon from '@/components/AppIcon.vue';
import { vehicleMarkerColors } from '@/icons/registry';
import { placeMapLabels } from '@/utils/map-labels';
import { vehicleStatusLabel } from '@/utils/format';
import type { ScenicArea, Vehicle } from '@/types/domain';
import mutedVehicleImage from '@/assets/brand/car-muted.svg';
import { hasPosition, communicationState, communicationLabels, reportText, speedText } from '@/utils/telemetry';
import vehicleImage from '../../../omo-mini-program/pictures/dengdaiquche/car.png';

const props = withDefaults(defineProps<{ scenic: ScenicArea; vehicles: Vehicle[]; selectedVehicleId?: string; motionEnabled?: boolean; effectVersion?: number; now?: number }>(), { motionEnabled: false, effectVersion: 0, now: () => Date.now() });
const emit = defineEmits<{ select: [vehicle: Vehicle] }>();
const mapKey = import.meta.env.VITE_TENCENT_MAP_KEY || '';
const container = ref<HTMLElement>();
const surface = ref<HTMLElement>();
const projectedSelection = ref<{ x: number; y: number } | null>(null);
const projectedVehicles = ref<Array<{ vehicle: Vehicle; x: number; y: number }>>([]);
const surfaceSize = ref({ width: 1000, height: 600 });
const currentZoom = ref(props.scenic.zoom);
const markerSizes = computed(() => {
  const scale = 2 ** ((currentZoom.value - 18) / 3);
  return {
    normal: Math.round(Math.max(24, Math.min(56, 56 * scale))),
    selected: Math.round(Math.max(28, Math.min(64, 64 * scale))),
  };
});
let projectionFrame = 0;
let resizeObserver: ResizeObserver | undefined;
const loadError = ref('');
const loading = ref(false);
const ready = ref(false);
const popupVehicleId = ref('');
let map: any;
let markerLayer: any;
let markerStyleKey = '';
let disposed = false;
let sdkTimer: ReturnType<typeof setTimeout> | undefined;
let sdkScript: HTMLScriptElement | undefined;
let sdkCallback = '';

let viewportSiteId = props.scenic.id;
let restoredViewport = false;
function saveViewport() {
  const center = map?.getCenter?.();
  const latitude = center?.getLat?.() ?? center?.lat ?? center?.latitude;
  const longitude = center?.getLng?.() ?? center?.lng ?? center?.longitude;
  const zoom = map?.getZoom?.();
  if (![latitude, longitude, zoom].every(Number.isFinite)) return;
  try { sessionStorage.setItem(`omo-map-camera:${viewportSiteId}`, JSON.stringify({ latitude, longitude, zoom })); } catch { /* Optional preference. */ }
}
function restoreViewport() {
  if (!map || !window.TMap) return false;
  try {
    const state = JSON.parse(sessionStorage.getItem(`omo-map-camera:${viewportSiteId}`) || 'null');
    if (!state || ![state.latitude, state.longitude, state.zoom].every(Number.isFinite) || Math.abs(state.latitude) > 85 || Math.abs(state.longitude) > 180 || state.zoom < 3 || state.zoom > 22) return false;
    map.setCenter(new window.TMap.LatLng(state.latitude, state.longitude));
    map.setZoom(state.zoom);
    currentZoom.value = state.zoom;
    return true;
  } catch { return false; }
}
const validVehicles = computed(() => props.vehicles.filter(vehicle => vehicle.scenicAreaId === props.scenic.id && hasPosition(vehicle)));
function toggleVehiclePopup(vehicle: Vehicle) {
  if (popupVehicleId.value === vehicle.id) {
    popupVehicleId.value = '';
    return;
  }
  popupVehicleId.value = vehicle.id;
  if (props.selectedVehicleId !== vehicle.id) emit('select', vehicle);
}
const bounds = computed(() => {
  const center = props.scenic.centerGcj02;
  const points = validVehicles.value.length ? validVehicles.value.map(vehicle => [vehicle.positionGcj02.longitude, vehicle.positionGcj02.latitude]) : [[center.longitude - .002, center.latitude - .002], [center.longitude + .002, center.latitude + .002]];
  const xs = points.map(([x]) => x!);
  const ys = points.map(([, y]) => y!);
  return { minX: Math.min(...xs) - .00001, maxX: Math.max(...xs) + .00001, minY: Math.min(...ys) - .00001, maxY: Math.max(...ys) + .00001 };
});
function fallbackPoint(lon: number, lat: number) {
  const b = bounds.value;
  const height = surfaceSize.value.height;
  const top = Math.min(196, height * .6);
  const bottom = Math.min(100, height * .25);
  const vertical = 1 - (lat - b.minY) / Math.max(b.maxY - b.minY, .00001);
  return { x: 14 + (lon - b.minX) / Math.max(b.maxX - b.minX, .00001) * 72, y: (top + vertical * (height - top - bottom)) / height * 100 };
}
function hasAgedPosition(vehicle: Vehicle) { return communicationState(vehicle, props.now) !== 'fresh'; }
function markerColor(vehicle: Vehicle) { const state = communicationState(vehicle, props.now); return state === 'offline' || state === 'unknown' ? '#737985' : state === 'delayed' ? '#9b650b' : vehicleMarkerColors[vehicle.status]; }
const fallbackMarkers = computed(() => validVehicles.value.map(vehicle => {
  const point = fallbackPoint(vehicle.positionGcj02.longitude, vehicle.positionGcj02.latitude);
  return { vehicle, ...point };
}));
const labelPoint = (vehicle: Vehicle, x: number, y: number) => {
  const selected = vehicle.id === props.selectedVehicleId;
  return {
    id: vehicle.id, x, y, selected,
    height: selected ? 100 : 74,
    width: selected ? 204 : 150,
    offset: (selected ? markerSizes.value.selected : markerSizes.value.normal) / 2 + 8,
  };
};
const fallbackLabels = computed(() => placeMapLabels(fallbackMarkers.value.map(point => labelPoint(point.vehicle, point.x * surfaceSize.value.width / 100, point.y * surfaceSize.value.height / 100)), surfaceSize.value.width, surfaceSize.value.height));
const sdkLabels = computed(() => placeMapLabels(projectedVehicles.value.map(point => labelPoint(point.vehicle, point.x, point.y)), surfaceSize.value.width, surfaceSize.value.height));
function fallbackLabelStyle(point: { vehicle: Vehicle; x: number; y: number }) {
  const label = fallbackLabels.value.get(point.vehicle.id);
  return { left: `${(label?.left || 0) - point.x * surfaceSize.value.width / 100 + 24}px`, top: `${(label?.top || 0) - point.y * surfaceSize.value.height / 100 + 24}px` };
}

function updateProjection() {
  projectionFrame = 0;
  if (surface.value?.clientWidth && surface.value.clientHeight) surfaceSize.value = { width: surface.value.clientWidth, height: surface.value.clientHeight };
  if (!map?.projectToContainer || !window.TMap) return;
  const zoom = map.getZoom?.();
  if (Number.isFinite(zoom)) currentZoom.value = zoom;
  const styleKey = `${markerSizes.value.normal}:${markerSizes.value.selected}`;
  if (markerLayer && markerStyleKey !== styleKey) {
    markerLayer.setStyles(createMarkerStyles());
    markerStyleKey = styleKey;
  }
  const project = (latitude: number, longitude: number) => map.projectToContainer(new window.TMap.LatLng(latitude, longitude));
  projectedVehicles.value = validVehicles.value.map(vehicle => { const point = project(vehicle.positionGcj02.latitude, vehicle.positionGcj02.longitude); return { vehicle, x: point.x, y: point.y }; }).filter(point => Number.isFinite(point.x) && Number.isFinite(point.y));
  const selected = validVehicles.value.find(vehicle => vehicle.id === props.selectedVehicleId);
  const point = selected ? project(selected.positionGcj02.latitude, selected.positionGcj02.longitude) : null;
  projectedSelection.value = point && Number.isFinite(point.x) && Number.isFinite(point.y) ? { x: point.x, y: point.y } : null;
}
function queueProjection() {
  if (!disposed && !projectionFrame) projectionFrame = requestAnimationFrame(updateProjection);
}

function loadSdk(): Promise<void> {
  if (window.TMap) return Promise.resolve();
  return new Promise((resolve, reject) => {
    sdkCallback = `omoTMapReady_${Date.now()}`;
    (window as any)[sdkCallback] = () => {
      clearTimeout(sdkTimer);
      delete (window as any)[sdkCallback];
      resolve();
    };
    sdkScript = document.createElement('script');
    sdkScript.src = `https://map.qq.com/api/gljs?v=1.exp&key=${encodeURIComponent(mapKey)}&callback=${sdkCallback}`;
    sdkScript.onerror = () => { clearTimeout(sdkTimer); reject(new Error('地图加载失败')); };
    sdkTimer = setTimeout(() => reject(new Error('地图加载超时')), 15_000);
    document.head.appendChild(sdkScript);
  });
}
function createMarkerStyles() {
  return Object.fromEntries((['available', 'active', 'charging', 'offline', 'fault', 'stale'] as const).flatMap(status => [false, true].map(selected => {
    const size = selected ? markerSizes.value.selected : markerSizes.value.normal;
    return [`${status}${selected ? '-selected' : ''}`, new window.TMap.MarkerStyle({
      width: size,
      height: size,
      anchor: { x: size / 2, y: size / 2 },
      src: status === 'stale' ? mutedVehicleImage : vehicleImage,
    })];
  })));
}
function renderLayers() {
  if (!map || !window.TMap) return;
  markerLayer?.setMap(null);
  const TMap = window.TMap;
  const styles = createMarkerStyles();
  markerStyleKey = `${markerSizes.value.normal}:${markerSizes.value.selected}`;
  markerLayer = new TMap.MultiMarker({ map, styles,
    geometries: validVehicles.value.map(vehicle => ({
      id: vehicle.id, styleId: `${['offline', 'unknown'].includes(communicationState(vehicle, props.now)) ? 'stale' : vehicle.status}${vehicle.id === props.selectedVehicleId ? '-selected' : ''}`,
      position: new TMap.LatLng(vehicle.positionGcj02.latitude, vehicle.positionGcj02.longitude),
    })),
  });
  markerLayer.on('click', (event: any) => {
    const vehicle = props.vehicles.find(item => item.id === event.geometry?.id);
    if (vehicle) toggleVehiclePopup(vehicle);
  });
  queueProjection();
}
function recenter() {
  if (!map || !window.TMap) return;
  const coordinates = validVehicles.value.map(vehicle => [vehicle.positionGcj02.longitude, vehicle.positionGcj02.latitude]);
  if (coordinates.length) {
    const longitudes = coordinates.map(point => point[0]!);
    const latitudes = coordinates.map(point => point[1]!);
    const west = Math.min(...longitudes), east = Math.max(...longitudes);
    const south = Math.min(...latitudes), north = Math.max(...latitudes);
    if (west !== east || south !== north) {
      const TMap = window.TMap;
      map.fitBounds(new TMap.LatLngBounds(new TMap.LatLng(south, west), new TMap.LatLng(north, east)), {
        padding: { top: 144, bottom: 96, left: 96, right: 192 }, minZoom: props.scenic.zoom, maxZoom: props.scenic.zoom, ease: { duration: 0 },
      });
    } else {
      map.setCenter(new window.TMap.LatLng(south, west));
      map.setZoom(props.scenic.zoom);
    }
    queueProjection();
    return;
  }
  map.setCenter(new window.TMap.LatLng(props.scenic.centerGcj02.latitude, props.scenic.centerGcj02.longitude));
  map.setZoom(props.scenic.zoom);
}
function focusVehicle(vehicle: Vehicle) {
  if (!map || !window.TMap || !hasPosition(vehicle)) return;
  const position = new window.TMap.LatLng(vehicle.positionGcj02.latitude, vehicle.positionGcj02.longitude);
  if (props.motionEnabled && map.panTo) map.panTo(position, { duration: 280 });
  else map.setCenter(position);
  queueProjection();
}
defineExpose({ recenter, ready, focusVehicle });
async function initialize() {
  if (!mapKey || loading.value || disposed) return;
  loadError.value = '';
  loading.value = true;
  try {
    await nextTick();
    await loadSdk();
    if (disposed || !container.value) return;
    const TMap = window.TMap;
    map = new TMap.Map(container.value, { center: new TMap.LatLng(props.scenic.centerGcj02.latitude, props.scenic.centerGcj02.longitude), zoom: props.scenic.zoom, pitch: 0, rotation: 0 });
    // Keep native zoom below our tools; this workspace uses a north-up view.
    const controlIds = TMap.constants?.DEFAULT_CONTROL_ID;
    const positions = TMap.constants?.CONTROL_POSITION;
    if (controlIds && positions) {
      map.removeControl(controlIds.ROTATION);
      const zoom = map.getControl(controlIds.ZOOM);
      zoom?.setPosition(positions.BOTTOM_RIGHT);
      zoom?.setClassName('omo-map-zoom');
    }
    map.on?.('bounds_changed', queueProjection);
    map.on?.('resize', queueProjection);
    renderLayers();
    ready.value = true;
    restoredViewport = restoreViewport();
    if (!restoredViewport) recenter();
  } catch (error) {
    if (!disposed) loadError.value = error instanceof Error ? error.message : '地图加载失败';
  } finally { loading.value = false; }
}
watch(() => props.vehicles, renderLayers, { deep: true });
watch(() => props.vehicles.map(vehicle => communicationState(vehicle, props.now)).join(','), renderLayers);
watch(() => props.selectedVehicleId, (id, previousId) => {
  if (popupVehicleId.value !== id) popupVehicleId.value = '';
  renderLayers();
  const vehicle = validVehicles.value.find(item => item.id === id);
  if (restoredViewport && !previousId && id) { restoredViewport = false; return; }
  if (vehicle) { restoredViewport = false; focusVehicle(vehicle); }
});
watch(() => props.scenic.id, id => { saveViewport(); viewportSiteId = id; popupVehicleId.value = ''; currentZoom.value = props.scenic.zoom; restoredViewport = restoreViewport(); if (!restoredViewport) recenter(); renderLayers(); });
watch(validVehicles, vehicles => {
  if (!vehicles.some(vehicle => vehicle.id === popupVehicleId.value)) popupVehicleId.value = '';
});
onMounted(() => {
  void initialize();
  resizeObserver = new ResizeObserver(queueProjection);
  if (surface.value) resizeObserver.observe(surface.value);
  queueProjection();
});
onBeforeUnmount(() => {
  saveViewport();
  disposed = true;
  resizeObserver?.disconnect();
  cancelAnimationFrame(projectionFrame);
  map?.off?.('bounds_changed', queueProjection);
  map?.off?.('resize', queueProjection);
  clearTimeout(sdkTimer);
  if (sdkCallback) delete (window as any)[sdkCallback];
  sdkScript?.remove();
  markerLayer?.setMap(null); map?.destroy?.();
});
</script>

<template>
  <div ref="surface" class="map-canvas" :style="{ '--vehicle-marker-size': `${markerSizes.normal}px`, '--selected-vehicle-marker-size': `${markerSizes.selected}px`, '--vehicle-marker-scale': markerSizes.selected / 64 }">
    <div v-if="mapKey && !loadError" ref="container" class="map-sdk" aria-label="车辆地图" />
    <div v-else class="map-fallback" aria-label="车辆位置示意图">
      <button v-for="point in fallbackMarkers" :key="point.vehicle.id" class="fallback-marker" :class="[`is-${point.vehicle.status}`, `communication-${communicationState(point.vehicle, now)}`, { selected: point.vehicle.id === selectedVehicleId }]" :style="{ left: `${point.x}%`, top: `${point.y}%` }" :aria-label="`查看车辆 ${point.vehicle.vehicleNo}，${parkingActive(point.vehicle.tripProgress) ? '临时停车' : vehicleStatusLabel[point.vehicle.status]}`" :aria-pressed="point.vehicle.id === selectedVehicleId" :aria-expanded="popupVehicleId === point.vehicle.id" @click="toggleVehiclePopup(point.vehicle)">
        <span v-if="motionEnabled && point.vehicle.id === selectedVehicleId" class="marker-selection-ambient" aria-hidden="true" />
        <span v-if="motionEnabled && point.vehicle.id === selectedVehicleId" :key="effectVersion" class="marker-selection-pulse" aria-hidden="true" />
        <span class="vehicle-photo-ring" :class="{ selected: point.vehicle.id === selectedVehicleId, 'is-temp-parking': parkingActive(point.vehicle.tripProgress) }" :style="{ '--vehicle-status': markerColor(point.vehicle) }" aria-hidden="true"><i /></span>
        <img class="vehicle-marker-image" :src="vehicleImage" alt="" />
        <span v-if="popupVehicleId === point.vehicle.id && fallbackLabels.get(point.vehicle.id)?.visible" class="vehicle-map-label fallback-marker-label" :class="{ 'is-selected': point.vehicle.id === selectedVehicleId }" :style="fallbackLabelStyle(point)"><strong>{{ point.vehicle.vehicleNo }}</strong><span class="marker-reading"><span :class="`status-${point.vehicle.status}`">{{ parkingActive(point.vehicle.tripProgress) ? '临时停车 ' + parkingElapsed(point.vehicle.tripProgress, now) : vehicleStatusLabel[point.vehicle.status] }}</span><small v-if="point.vehicle.id === selectedVehicleId">{{ speedText(point.vehicle) }}</small></span><small class="marker-communication" :class="`communication-${communicationState(point.vehicle, now)}`">{{ communicationLabels[communicationState(point.vehicle, now)] }}</small><small v-if="point.vehicle.id === selectedVehicleId && hasAgedPosition(point.vehicle)" class="marker-age">{{ reportText(point.vehicle) }}</small></span>
      </button>
      <div class="map-key-notice"><AppIcon name="info" /><span>{{ loadError || '底图未连接，显示位置示意' }}</span><el-button v-if="mapKey" text size="small" @click="initialize">重试</el-button></div>
    </div>
    <button v-for="point in ready ? projectedVehicles : []" v-show="popupVehicleId === point.vehicle.id && sdkLabels.get(point.vehicle.id)?.visible" :key="`label-${point.vehicle.id}`" class="vehicle-map-label sdk-vehicle-label" :class="{ 'is-selected': point.vehicle.id === selectedVehicleId }" :style="{ left: `${sdkLabels.get(point.vehicle.id)?.left || 0}px`, top: `${sdkLabels.get(point.vehicle.id)?.top || 0}px` }" :aria-label="`查看车辆 ${point.vehicle.vehicleNo}，${parkingActive(point.vehicle.tripProgress) ? '临时停车' : vehicleStatusLabel[point.vehicle.status]}`" :aria-pressed="point.vehicle.id === selectedVehicleId" @click="emit('select', point.vehicle)"><strong>{{ point.vehicle.vehicleNo }}</strong><span class="marker-reading"><span :class="`status-${point.vehicle.status}`">{{ parkingActive(point.vehicle.tripProgress) ? '临时停车 ' + parkingElapsed(point.vehicle.tripProgress, now) : vehicleStatusLabel[point.vehicle.status] }}</span><small v-if="point.vehicle.id === selectedVehicleId">{{ speedText(point.vehicle) }}</small></span><small class="marker-communication" :class="`communication-${communicationState(point.vehicle, now)}`">{{ communicationLabels[communicationState(point.vehicle, now)] }}</small><small v-if="point.vehicle.id === selectedVehicleId && hasAgedPosition(point.vehicle)" class="marker-age">{{ reportText(point.vehicle) }}</small></button>
    <span v-for="point in ready ? projectedVehicles : []" :key="`status-${point.vehicle.id}`" class="vehicle-photo-ring sdk-photo-ring" :class="{ selected: point.vehicle.id === selectedVehicleId, 'is-temp-parking': parkingActive(point.vehicle.tripProgress) }" :style="{ left: `${point.x}px`, top: `${point.y}px`, '--vehicle-status': markerColor(point.vehicle) }" aria-hidden="true"><i /></span>
    <span v-if="ready && motionEnabled && projectedSelection" class="sdk-selection-ambient marker-selection-ambient" :style="{ left: `${projectedSelection.x}px`, top: `${projectedSelection.y}px` }" aria-hidden="true" />
    <span v-if="ready && motionEnabled && projectedSelection" :key="`pulse-${effectVersion}-${selectedVehicleId}`" class="sdk-selection-pulse" :style="{ left: `${projectedSelection.x}px`, top: `${projectedSelection.y}px` }" aria-hidden="true"><span class="marker-selection-pulse" /></span>
    <div v-if="motionEnabled" :key="`scan-${effectVersion}`" class="map-ambient-sweep" aria-hidden="true" />
    <span v-if="loading" class="map-loading" role="status">地图加载中…</span>
    <div class="map-watermark">{{ scenic.shortName }}</div>
  </div>
</template>
