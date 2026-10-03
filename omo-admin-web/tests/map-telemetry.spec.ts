import { createPinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MapView from '../src/views/MapView.vue';
import { useAppStore } from '../src/stores/app';
import type { Vehicle } from '../src/types/domain';

const { mapVehicles } = vi.hoisted(() => ({ mapVehicles: vi.fn() }));
vi.mock('../src/api', () => ({ api: { mapVehicles }, isMockMode: false }));

const now = Date.parse('2026-10-01T08:00:00Z');
const validPosition = { longitude: 112.94684, latitude: 28.17047 };
function vehicle(overrides: Partial<Vehicle> = {}): Vehicle {
  return { id: 'vehicle-test', vehicleNo: 'TEST-01', scenicAreaId: 'tianmashan', status: 'available', batteryPercent: 80, speedKph: 0, heartbeatAt: new Date(now - 60_000).toISOString(), positionWgs84: validPosition, positionGcj02: validPosition, ...overrides };
}

let wrapper: ReturnType<typeof mount> | undefined;
async function render(rows: Vehicle[]) {
  mapVehicles.mockResolvedValue(rows);
  const pinia = createPinia();
  const store = useAppStore(pinia);
  store.scenicAreas = [{ id: 'tianmashan', name: '测试景区', shortName: '测试', status: 'active', centerGcj02: validPosition, zoom: 16, routeGeoJson: { type: 'FeatureCollection', features: [] } }];
  wrapper = mount(MapView, { global: { plugins: [pinia], directives: { loading: () => {} }, stubs: {
    TencentMap: true, VehicleControlDialog: true, VehicleStatusLegend: true,
    ElInput: true, ElSelect: true, ElOption: true, ElEmpty: true, ElTag: true,
    ElTimeline: true, ElTimelineItem: true, ElResult: true,
    ElButton: { template: '<button><slot /></button>' },
    ElDrawer: { props: ['modelValue'], template: '<div v-if="modelValue" class="test-drawer"><slot /></div>' },
  } } });
  await flushPromises();
  return wrapper;
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(now); });
afterEach(() => { wrapper?.unmount(); wrapper = undefined; vi.useRealTimers(); vi.clearAllMocks(); });

describe('map telemetry presentation', () => {
  it('plots fresh valid telemetry and labels availability as a business state', async () => {
    const view = await render([vehicle()]);
    expect(view.findComponent({ name: 'TencentMap' }).props('vehicles')).toHaveLength(1);
    expect(view.find('.map-telemetry-notice').exists()).toBe(false);
    expect(view.text()).toContain('业务可用');
    expect(view.text()).not.toContain('可调度');
    expect(view.find('.vehicle-list-item').text()).toContain('心跳正常');
  });

  it('shows stale heartbeats as historical without changing business status', async () => {
    const data = vehicle({ heartbeatAt: new Date(now - 301_000).toISOString() });
    const view = await render([data]);
    expect(view.findComponent({ name: 'TencentMap' }).props('vehicles')).toHaveLength(1);
    expect(view.find('.map-telemetry-notice').text()).toContain('仅供历史参考');
    expect(view.find('.vehicle-list-item').text()).toContain('业务可用');
    await view.find('.vehicle-list-item').trigger('click');
    expect(view.find('.test-drawer').text()).toContain('超过 5 分钟未上报');
    expect(data.status).toBe('available');
  });

  it('keeps a vehicle with no valid position in the list but excludes its map marker', async () => {
    const view = await render([vehicle({ positionGcj02: { latitude: 0, longitude: 0 }, positionWgs84: { latitude: 0, longitude: 0 } })]);
    expect(view.findComponent({ name: 'TencentMap' }).props('vehicles')).toEqual([]);
    expect(view.findAll('.vehicle-list-item')).toHaveLength(1);
    expect(view.find('.vehicle-list-item').text()).toContain('暂无有效位置');
    expect(view.find('.map-live-indicator').text()).toContain('0 / 1 台');
    await view.find('.vehicle-list-item').trigger('click');
    expect(view.find('.test-drawer').text()).toContain('该车辆未绘制在地图上');
    expect(view.find('.coordinate-box').text()).not.toContain('0.000000');
  });

  it('updates heartbeat freshness even without a new API response', async () => {
    const view = await render([vehicle({ heartbeatAt: new Date(now - 299_000).toISOString() })]);
    expect(view.find('.vehicle-list-item').text()).toContain('心跳正常');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(view.find('.vehicle-list-item').text()).toContain('心跳过期');
  });
});
