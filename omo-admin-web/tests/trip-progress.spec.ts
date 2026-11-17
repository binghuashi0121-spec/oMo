import { mount } from '@vue/test-utils';
import { expect, it } from 'vitest';
import ParkingBadge from '../src/components/ParkingBadge.vue';
import { parkingElapsed, totalParking, tripDistance } from '../src/utils/trip-progress';
import type { TripProgress } from '../src/types/domain';
const now = Date.parse('2026-11-11T13:00:00Z');
const progress: TripProgress = { isTempParking: true, parkingStartedAt: '2026-11-11T12:59:00Z', parkingSeconds: 90, distanceMeters: 40.506, checkedAt: '2026-11-11T13:00:00Z', reportedAt: null };
it('ticks both current and accumulated parking and removes the badge on server recovery', async () => {
  expect(parkingElapsed(progress, now + 1000)).toBe('01:01');
  expect(totalParking(progress, now + 1000)).toBe('01:31');
  expect(tripDistance(progress)).toBe('0.04 km');
  const wrapper = mount(ParkingBadge, { props: { progress, now } });
  expect(wrapper.text()).toContain('临时停车 01:00');
  await wrapper.setProps({ now: now + 1000 }); expect(wrapper.text()).toContain('01:01');
  await wrapper.setProps({ progress: { ...progress, isTempParking: false, parkingStartedAt: null } });
  expect(wrapper.find('.parking-badge').exists()).toBe(false);
  expect(totalParking({ ...progress, isTempParking: false }, now + 60000)).toBe('01:30');
  wrapper.unmount();
});
it('keeps absent and invalid runtime values unknown', () => {
  expect(parkingElapsed(undefined, now)).toBe('—');
  expect(tripDistance(undefined)).toBe('—');
  expect(totalParking(undefined, now)).toBe('—');
});
