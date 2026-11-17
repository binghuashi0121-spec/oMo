import { computed, defineComponent, ref } from 'vue';
import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useTelemetryClock } from '../src/composables/useTelemetryClock';
import { batteryText, communicationState, hasPosition, reportText, speedText } from '../src/utils/telemetry';
import type { Vehicle } from '../src/types/domain';

const now = Date.parse('2026-11-10T02:50:00Z');
const vehicle: Vehicle = { id: 'car', vehicleNo: 'OMO_0008', scenicAreaId: 'tianmashan', status: 'available',
  batteryPercent: 45.238, speedKph: 0, heartbeatAt: new Date(now).toISOString(),
  communication: { state: 'fresh', reportedAt: new Date(now).toISOString(), checkedAt: new Date(now).toISOString(), ageMs: 0 },
  telemetryQuality: { batteryKnown: true, speedKnown: false, positionKnown: true },
  positionGcj02: { latitude: 28.17, longitude: 112.94 }, positionWgs84: { latitude: 28.17, longitude: 112.94 } };

afterEach(() => vi.useRealTimers());

describe('telemetry display', () => {
  it.each([[60_000, 'fresh'], [60_001, 'delayed'], [300_000, 'delayed'], [300_001, 'offline']])('uses the exact %s ms boundary', (age, state) => {
    expect(communicationState(vehicle, now + Number(age))).toBe(state);
  });

  it('ages retained data during failed refreshes and recovers on a new report', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now + 59_000);
    const report = ref(vehicle);
    const wrapper = mount(defineComponent({ setup() {
      const clock = useTelemetryClock();
      return { state: computed(() => communicationState(report.value, clock.value)) };
    }, template: '<span>{{ state }}</span>' }));
    expect(wrapper.text()).toBe('fresh');
    await vi.advanceTimersByTimeAsync(2000);
    expect(wrapper.text()).toBe('delayed');
    // A failed poll leaves the last good packet in place.
    await Promise.reject(new Error('network')).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(240_000);
    expect(wrapper.text()).toBe('offline');
    report.value = { ...vehicle, communication: { ...vehicle.communication!, reportedAt: new Date(Date.now()).toISOString() } };
    await vi.advanceTimersByTimeAsync(1000);
    expect(wrapper.text()).toBe('fresh');
    wrapper.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('preserves business state while unknown speed and missing position remain explicit', () => {
    expect(speedText(vehicle)).toBe('—');
    expect(batteryText(vehicle)).toBe('45%');
    expect(vehicle.status).toBe('available');
    expect(hasPosition({ ...vehicle, telemetryQuality: { ...vehicle.telemetryQuality!, positionKnown: false } })).toBe(false);
    const missing = { ...vehicle, communication: { ...vehicle.communication!, reportedAt: null } };
    expect(communicationState(missing, now)).toBe('unknown');
    expect(reportText(missing)).toBe('上报时间未知');
    expect(communicationState({ ...vehicle, communication: { ...vehicle.communication!, reportedAt: new Date(now + 5001).toISOString() } }, now)).toBe('unknown');
  });
});
