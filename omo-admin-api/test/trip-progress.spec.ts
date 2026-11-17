import { expect, it } from 'vitest';
import { summarizeTripProgress } from '../src/domain/trip-progress';
const now = Date.parse('2026-11-11T13:00:00Z');
it('counts parked wall time without requiring fresh phone reports, merging overlapping sessions', () => {
  const result = summarizeTripProgress({ isTempParking: true, distanceMetersRaw: 40.5, parkingSessions: [
    { startAt: '2026-11-11T12:57:00Z', endAt: '2026-11-11T12:58:00Z' },
    { startAt: '2026-11-11T12:57:30Z', endAt: '2026-11-11T12:58:00Z' },
    { startAt: '2026-11-11T12:59:00Z', endAt: null },
    { startAt: 'invalid', endAt: null },
  ] }, now);
  expect(result).toMatchObject({ isTempParking: true, parkingStartedAt: '2026-11-11T12:59:00.000Z', parkingSeconds: 120, distanceMeters: 40.5, reportedAt: null });
});
it('does not infer parking from speed, missing flags or unclosed historical sessions', () => {
  const data = { speed: 0, parkingSessions: [{ startAt: '2026-11-11T12:59:00Z', endAt: null }] };
  expect(summarizeTripProgress(data, now)).toMatchObject({ isTempParking: null, parkingStartedAt: null, parkingSeconds: 0, distanceMeters: null });
  expect(summarizeTripProgress({ ...data, isTempParking: false }, now)).toMatchObject({ isTempParking: false, parkingSeconds: 0 });
});
