import type { TripProgress } from './models';
import { toIso } from './rules';

export function summarizeTripProgress(runtime: Record<string, any>, now = Date.now()): TripProgress {
  const timestamp = (value: unknown): number => {
    try { return Date.parse(toIso(value, '')); } catch { return Number.NaN; }
  };
  const parked = typeof runtime.isTempParking === 'boolean' ? runtime.isTempParking : null;
  const sessions = Array.isArray(runtime.parkingSessions) ? runtime.parkingSessions : [];
  const intervals: Array<[number, number]> = [];
  let startedAt: string | null = null;
  for (const session of sessions) {
    const start = timestamp(session.startAt);
    const open = session.endAt == null;
    const end = open && parked ? now : timestamp(session.endAt);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > now || end < start) continue;
    intervals.push([start, Math.min(now, end)]);
    if (open && parked && (!startedAt || start > Date.parse(startedAt))) startedAt = new Date(start).toISOString();
  }
  // Merge overlapping legacy sessions instead of counting the same seconds twice.
  intervals.sort((a, b) => a[0] - b[0]);
  let totalMs = 0, until = -Infinity;
  for (const [start, end] of intervals) { totalMs += Math.max(0, end - Math.max(start, until)); until = Math.max(until, end); }
  const raw = runtime.distanceMetersRaw;
  const meters = typeof raw === 'number' || (typeof raw === 'string' && raw.trim()) ? Number(raw) : Number.NaN;
  const reported = timestamp(runtime.lastUpdateAt || runtime.updateTime);
  return { isTempParking: parked, parkingStartedAt: startedAt, parkingSeconds: Math.floor(totalMs / 1000),
    distanceMeters: Number.isFinite(meters) && meters >= 0 ? meters : null,
    checkedAt: new Date(now).toISOString(), reportedAt: Number.isFinite(reported) ? new Date(reported).toISOString() : null };
}
