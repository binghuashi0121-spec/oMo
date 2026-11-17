import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import TencentMap from '../src/components/TencentMap.vue';
import type { ScenicArea, Vehicle } from '../src/types/domain';

const scenic: ScenicArea = { id: 'a', name: '天马山景区', shortName: '天马山', status: 'active', centerGcj02: { latitude: 28.17, longitude: 112.94 }, zoom: 16, routeGeoJson: { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[112.94, 28.17], [112.95, 28.18]] } }] } };
const vehicle: Vehicle = { id: 'car', scenicAreaId: 'a', vehicleNo: 'OMO-0008', status: 'available', batteryPercent: 80, heartbeatAt: new Date().toISOString(), positionWgs84: { latitude: 28.17, longitude: 112.94 }, positionGcj02: { latitude: 28.17, longitude: 112.94 }, speedKph: 0 };
const stubs = { ElButton: { template: '<button @click="$emit(\'click\')"><slot /></button>' } };

afterEach(() => { sessionStorage.clear(); delete window.TMap; vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.useRealTimers(); });
function mockSdk() {
  const map = { fitBounds: vi.fn(), setCenter: vi.fn(), setZoom: vi.fn(), getZoom: vi.fn(() => scenic.zoom), destroy: vi.fn(), on: vi.fn(), off: vi.fn(), panTo: vi.fn(), projectToContainer: vi.fn((point: { latitude: number; longitude: number }) => ({ x: point.longitude * 10, y: point.latitude * 10 })) };
  const layers: Array<{ setMap: ReturnType<typeof vi.fn>; setStyles: ReturnType<typeof vi.fn>; on: ReturnType<typeof vi.fn> }> = [];
  function Layer() { const layer = { setMap: vi.fn(), setStyles: vi.fn(), on: vi.fn() }; layers.push(layer); return layer; }
  window.TMap = { Map: vi.fn(function () { return map; }), LatLng: function (latitude: number, longitude: number) { return { latitude, longitude }; }, LatLngBounds: function (southWest: unknown, northEast: unknown) { return { southWest, northEast }; }, MultiMarker: vi.fn(Layer), MultiPolyline: vi.fn(Layer), MarkerStyle: function (value: unknown) { return value; }, PolylineStyle: function (value: unknown) { return value; } };
  return { map, layers };
}

describe('vehicle map view lifecycle', () => {
  it('shows a blue parking ring with effects disabled and removes it on recovery without resetting view', async () => {
    vi.stubEnv('VITE_TENCENT_MAP_KEY', 'local-test-key');
    const { map } = mockSdk();
    const parked: Vehicle = { ...vehicle, status: 'active', tripProgress: { isTempParking: true, parkingStartedAt: new Date().toISOString(), parkingSeconds: 0, distanceMeters: 40, checkedAt: new Date().toISOString(), reportedAt: null } };
    const wrapper = mount(TencentMap, { props: { scenic, vehicles: [parked], selectedVehicleId: parked.id, motionEnabled: false }, global: { stubs } });
    await flushPromises(); await new Promise(resolve => setTimeout(resolve, 30));
    expect(wrapper.find('.sdk-photo-ring.is-temp-parking').exists()).toBe(true);
    const centers = map.setCenter.mock.calls.length, frames = map.fitBounds.mock.calls.length;
    await wrapper.setProps({ vehicles: [{ ...parked, tripProgress: { ...parked.tripProgress!, isTempParking: false, parkingStartedAt: null } }] });
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(wrapper.find('.sdk-photo-ring.is-temp-parking').exists()).toBe(false);
    expect(map.setCenter).toHaveBeenCalledTimes(centers); expect(map.fitBounds).toHaveBeenCalledTimes(frames);
    wrapper.unmount();
  });
  it('frames the fleet at entry without recentering on selection or telemetry', async () => {
    vi.stubEnv('VITE_TENCENT_MAP_KEY', 'local-test-key');
    const { map } = mockSdk();
    const distant = { ...vehicle, id: 'far', positionGcj02: { latitude: 28.19, longitude: 112.96 } };
    const wrapper = mount(TencentMap, { props: { scenic, vehicles: [vehicle, distant], selectedVehicleId: vehicle.id }, global: { stubs } });
    await flushPromises();
    expect(map.fitBounds).toHaveBeenCalledWith({ southWest: { latitude: 28.17, longitude: 112.94 }, northEast: { latitude: 28.19, longitude: 112.96 } }, expect.objectContaining({ minZoom: scenic.zoom, maxZoom: scenic.zoom, padding: { top: 144, bottom: 96, left: 96, right: 192 } }));
    expect(map.setCenter).not.toHaveBeenCalled();
    await wrapper.setProps({ vehicles: [{ ...vehicle, batteryPercent: 70 }, distant] });
    expect(map.fitBounds).toHaveBeenCalledOnce();
    await wrapper.setProps({ selectedVehicleId: distant.id });
    expect(map.setCenter).toHaveBeenCalledWith(distant.positionGcj02);
    expect(map.fitBounds).toHaveBeenCalledOnce();
    const options = window.TMap.MultiMarker.mock.calls.at(-1)![0];
    expect(options.styles['available-selected'].src).toContain('car.png');
    expect(options.geometries.find((item: { id: string }) => item.id === distant.id).position).toEqual(distant.positionGcj02);
    wrapper.unmount();
  });

  it('grays expired SDK markers without changing position or business status', async () => {
    vi.stubEnv('VITE_TENCENT_MAP_KEY', 'local-test-key');
    const { map } = mockSdk();
    const now = Date.now();
    const report = { ...vehicle, communication: { state: 'fresh' as const, reportedAt: new Date(now).toISOString(), checkedAt: new Date(now).toISOString(), ageMs: 0 }, telemetryQuality: { batteryKnown: true, speedKnown: false, positionKnown: true } };
    const wrapper = mount(TencentMap, { props: { scenic, vehicles: [report], now, selectedVehicleId: report.id }, global: { stubs } });
    await flushPromises();
    await wrapper.setProps({ now: now + 300_001 });
    const options = window.TMap.MultiMarker.mock.calls.at(-1)![0];
    expect(options.geometries[0].styleId).toBe('stale-selected');
    expect(options.styles['stale-selected'].src).toContain('car-muted.svg');
    expect(options.geometries[0].position).toEqual(vehicle.positionGcj02);
    expect(map.setCenter).toHaveBeenCalledTimes(1);
    expect(map.setCenter).toHaveBeenCalledWith(vehicle.positionGcj02);
    expect(report.status).toBe('available');
    await wrapper.setProps({ vehicles: [{ ...report, telemetryQuality: { ...report.telemetryQuality, positionKnown: false } }] });
    expect(window.TMap.MultiMarker.mock.calls.at(-1)![0].geometries).toEqual([]);
    wrapper.unmount();
  });

  it('keeps native zoom away from workspace tools without removing scale or attribution', async () => {
    vi.stubEnv('VITE_TENCENT_MAP_KEY', 'local-test-key');
    const { map } = mockSdk();
    const zoom = { setPosition: vi.fn(), setClassName: vi.fn() };
    const removeControl = vi.fn();
    const getControl = vi.fn(() => zoom);
    Object.assign(map, { removeControl, getControl });
    window.TMap.constants = { DEFAULT_CONTROL_ID: { ROTATION: 'rotation', ZOOM: 'zoom', SCALE: 'scale' }, CONTROL_POSITION: { BOTTOM_RIGHT: 'bottom-right' } };
    const wrapper = mount(TencentMap, { props: { scenic, vehicles: [vehicle] }, global: { stubs } });
    await flushPromises();
    expect(removeControl).toHaveBeenCalledExactlyOnceWith('rotation');
    expect(getControl).toHaveBeenCalledWith('zoom');
    expect(zoom.setPosition).toHaveBeenCalledWith('bottom-right');
    expect(zoom.setClassName).toHaveBeenCalledWith('omo-map-zoom');
    wrapper.unmount();
  });

  it('retains the viewport on telemetry refresh, and focuses only explicit selection or recenter', async () => {
    vi.stubEnv('VITE_TENCENT_MAP_KEY', 'local-test-key');
    const { map } = mockSdk();
    const distant = { ...vehicle, id: 'far', positionGcj02: { latitude: 28.19, longitude: 112.96 } };
    const wrapper = mount(TencentMap, { props: { scenic, vehicles: [vehicle, distant] }, global: { stubs } });
    await flushPromises();
    await wrapper.setProps({ vehicles: [{ ...vehicle, batteryPercent: 79, positionGcj02: { latitude: 28.175, longitude: 112.945 } }] });
    expect(map.setCenter).not.toHaveBeenCalled();
    expect(map.setZoom).not.toHaveBeenCalled();
    await wrapper.setProps({ selectedVehicleId: vehicle.id });
    expect(map.setCenter).toHaveBeenCalledWith({ latitude: 28.175, longitude: 112.945 });
    expect(map.setZoom).not.toHaveBeenCalled();
    await wrapper.setProps({ vehicles: [{ ...vehicle, batteryPercent: 78 }] });
    expect(map.setCenter).toHaveBeenCalledTimes(1);
    (wrapper.vm as unknown as { recenter(): void }).recenter();
    expect(map.setCenter).toHaveBeenCalledTimes(2);
    expect(map.fitBounds).toHaveBeenCalledTimes(1);
    await wrapper.setProps({ scenic: { ...scenic, id: 'b', zoom: 14 } });
    expect(map.fitBounds).toHaveBeenCalledTimes(1);
    wrapper.unmount();
    expect(map.destroy).toHaveBeenCalledOnce();
  });

  it('uses the latest vehicle on marker clicks and removes replaced SDK layers', async () => {
    vi.stubEnv('VITE_TENCENT_MAP_KEY', 'local-test-key');
    const { layers } = mockSdk();
    const wrapper = mount(TencentMap, { props: { scenic, vehicles: [vehicle] }, global: { stubs } });
    await flushPromises();
    const initial = [...layers];
    const updated = { ...vehicle, batteryPercent: 65 };
    await wrapper.setProps({ vehicles: [updated] });
    initial.forEach(layer => expect(layer.setMap).toHaveBeenCalledWith(null));
    const latest = layers.at(-1)!;
    latest.on.mock.calls[0]![1]({ geometry: { id: 'car' } });
    expect(wrapper.emitted('select')?.[0]).toEqual([updated]);
    wrapper.unmount();
  });

  it('shows selectable positions without a route overlay when the SDK is unavailable', async () => {
    vi.stubEnv('VITE_TENCENT_MAP_KEY', '');
    const wrapper = mount(TencentMap, { props: { scenic: { ...scenic, routeSource: 'preset', routeVerification: 'pending' }, vehicles: [vehicle], motionEnabled: true }, global: { stubs } });
    expect(wrapper.text()).toContain('底图未连接，显示位置示意');
    expect(wrapper.html()).not.toMatch(/NaN|Infinity/);
    expect(wrapper.findAll('polyline')).toHaveLength(0);
    await wrapper.get('.fallback-marker').trigger('click');
    expect(wrapper.emitted('select')?.[0]).toEqual([vehicle]);
    expect(wrapper.get('.fallback-marker').attributes('aria-expanded')).toBe('true');
    expect(wrapper.find('.fallback-marker-label').exists()).toBe(true);
    await wrapper.get('.fallback-marker').trigger('click');
    expect(wrapper.get('.fallback-marker').attributes('aria-expanded')).toBe('false');
    expect(wrapper.find('.fallback-marker-label').exists()).toBe(false);
    expect(wrapper.emitted('select')).toHaveLength(1);
    wrapper.unmount();
  });
  it('ignores preset route geometry and keeps vehicle effects quiet during telemetry refresh', async () => {
    vi.useFakeTimers();
    vi.stubEnv('VITE_TENCENT_MAP_KEY', 'local-test-key');
    const { map } = mockSdk();
    const wrapper = mount(TencentMap, { props: { scenic, vehicles: [vehicle], selectedVehicleId: vehicle.id, motionEnabled: true, effectVersion: 1 }, global: { stubs } });
    await flushPromises();
    await vi.advanceTimersByTimeAsync(20);
    expect(map.panTo).not.toHaveBeenCalled();
    expect(map.setCenter).toHaveBeenCalledWith(vehicle.positionGcj02);
    expect(window.TMap.MultiPolyline).not.toHaveBeenCalled();
    expect(wrapper.findAll('polyline')).toHaveLength(0);
    const sweep = wrapper.get('.map-ambient-sweep').element;
    await wrapper.setProps({ vehicles: [{ ...vehicle, batteryPercent: 75 }] });
    expect(wrapper.get('.map-ambient-sweep').element).toBe(sweep);
    const panCalls = map.panTo.mock.calls.length;
    await wrapper.setProps({ effectVersion: 2 });
    expect(wrapper.get('.map-ambient-sweep').element).not.toBe(sweep);
    expect(map.panTo).toHaveBeenCalledTimes(panCalls);
    await wrapper.setProps({ motionEnabled: false });
    expect(wrapper.find('.patrol-route-light').exists()).toBe(false);
    expect(wrapper.find('.map-ambient-sweep').exists()).toBe(false);
    wrapper.unmount();
    expect(map.off).toHaveBeenCalledWith('bounds_changed', expect.any(Function));
    expect(map.off).toHaveBeenCalledWith('resize', expect.any(Function));
  });

  it('keeps SDK labels attached to projected positions during pan without moving the viewport', async () => {
    vi.useFakeTimers();
    vi.stubEnv('VITE_TENCENT_MAP_KEY', 'local-test-key');
    const { map, layers } = mockSdk();
    map.projectToContainer.mockReturnValue({ x: 250, y: 250 });
    const wrapper = mount(TencentMap, { attachTo: document.body, props: { scenic, vehicles: [vehicle], selectedVehicleId: vehicle.id }, global: { stubs } });
    await flushPromises();
    await vi.advanceTimersByTimeAsync(20);
    expect(wrapper.get('.sdk-vehicle-label').isVisible()).toBe(false);
    const clickMarker = layers.at(-1)!.on.mock.calls[0]![1];
    clickMarker({ geometry: { id: vehicle.id } });
    await flushPromises();
    expect(wrapper.get('.sdk-vehicle-label').isVisible()).toBe(true);
    expect(wrapper.get('.sdk-vehicle-label').attributes('style')).toContain('left: 278px');
    expect(wrapper.get('.sdk-vehicle-label').text()).toContain('OMO-0008');
    const centers = map.setCenter.mock.calls.length;
    map.projectToContainer.mockReturnValue({ x: 400, y: 300 });
    map.on.mock.calls.find(call => call[0] === 'bounds_changed')![1]();
    await vi.advanceTimersByTimeAsync(20);
    expect(wrapper.get('.sdk-vehicle-label').attributes('style')).toContain('left: 428px');
    expect(map.setCenter).toHaveBeenCalledTimes(centers);
    clickMarker({ geometry: { id: vehicle.id } });
    await flushPromises();
    expect(wrapper.get('.sdk-vehicle-label').isVisible()).toBe(false);
    expect(map.setCenter).toHaveBeenCalledTimes(centers);
    await wrapper.get('.sdk-vehicle-label').trigger('click');
    expect(wrapper.emitted('select')?.[0]).toEqual([vehicle]);
    wrapper.unmount();
  });

  it('resizes SDK markers in place through zoom changes, bounds and telemetry refresh', async () => {
    vi.useFakeTimers();
    vi.stubEnv('VITE_TENCENT_MAP_KEY', 'local-test-key');
    const { map, layers } = mockSdk();
    map.getZoom.mockReturnValue(18);
    const wrapper = mount(TencentMap, { props: { scenic, vehicles: [vehicle], selectedVehicleId: vehicle.id, effectVersion: 1, motionEnabled: true }, global: { stubs } });
    await flushPromises();
    await vi.advanceTimersByTimeAsync(20);
    const initialLayerCount = window.TMap.MultiMarker.mock.calls.length;
    const centers = map.setCenter.mock.calls.length;
    const sweep = wrapper.get('.map-ambient-sweep').element;
    const boundsChanged = map.on.mock.calls.find(call => call[0] === 'bounds_changed')![1];
    for (const [zoom, normal, selected] of [[17.5, 50, 57], [17, 44, 51], [16, 35, 40], [0, 24, 28], [25, 56, 64]]) {
      map.getZoom.mockReturnValue(zoom);
      boundsChanged();
      await vi.advanceTimersByTimeAsync(20);
      const styles = layers.at(-1)!.setStyles.mock.calls.at(-1)![0];
      expect(styles.available).toMatchObject({ width: normal, height: normal, anchor: { x: normal / 2, y: normal / 2 } });
      expect(styles['available-selected']).toMatchObject({ width: selected, height: selected });
      expect((wrapper.element as HTMLElement).style.getPropertyValue('--selected-vehicle-marker-size')).toBe(`${selected}px`);
      expect(window.TMap.MultiMarker.mock.calls).toHaveLength(initialLayerCount);
    }
    map.getZoom.mockReturnValue(16);
    boundsChanged();
    await vi.advanceTimersByTimeAsync(20);
    await wrapper.setProps({ vehicles: [{ ...vehicle, batteryPercent: 65 }] });
    expect(window.TMap.MultiMarker.mock.calls.at(-1)![0].styles.available.width).toBe(35);
    expect(wrapper.get('.map-ambient-sweep').element).toBe(sweep);
    expect(map.setCenter).toHaveBeenCalledTimes(centers);
    wrapper.unmount();
  });

});


it('isolates vehicles and restores each site camera after switching', async () => {
  vi.stubEnv('VITE_TENCENT_MAP_KEY', 'local-test-key');
  const first = mockSdk();
  Object.assign(first.map, { getCenter: () => ({ getLat: () => 29.6, getLng: () => 106.5 }), getZoom: () => 17 });
  const wrapper = mount(TencentMap, { props: { scenic, vehicles: [vehicle, { ...vehicle, id: 'other', scenicAreaId: 'b' }] }, global: { stubs } });
  await flushPromises();
  expect(window.TMap.MultiMarker.mock.calls.at(-1)![0].geometries.map((g: {id: string}) => g.id)).toEqual(['car']);
  wrapper.unmount();
  const second = mockSdk();
  const siteB = mount(TencentMap, { props: { scenic: { ...scenic, id: 'b', centerGcj02: { latitude: 30, longitude: 107 } }, vehicles: [] }, global: { stubs } });
  await flushPromises();
  expect(second.map.setCenter).toHaveBeenCalledWith({ latitude: 30, longitude: 107 });
  siteB.unmount();
  const third = mockSdk();
  const returned = mount(TencentMap, { props: { scenic, vehicles: [] }, global: { stubs } });
  await flushPromises();
  expect(third.map.setCenter).toHaveBeenCalledWith({ latitude: 29.6, longitude: 106.5 });
  expect(third.map.setZoom).toHaveBeenCalledWith(17);
  await returned.setProps({ vehicles: [vehicle], selectedVehicleId: vehicle.id });
  expect(third.map.setCenter).toHaveBeenCalledTimes(1);
  returned.unmount();
});
