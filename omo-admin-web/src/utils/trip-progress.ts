import type { TripProgress } from '@/types/domain';

export function parkingActive(progress?: TripProgress) { return progress?.isTempParking === true; }
export function durationText(seconds: number) {
  const value = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(value / 3600), minutes = Math.floor(value % 3600 / 60), rest = value % 60;
  return `${hours ? `${hours}:` : ''}${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
}
export function parkingElapsed(progress: TripProgress | undefined, now: number): string {
  const started = Date.parse(progress?.parkingStartedAt || '');
  return parkingActive(progress) && Number.isFinite(started) ? durationText((now - started) / 1000) : '—';
}
export function totalParking(progress: TripProgress | undefined, now: number): string {
  if (!progress) return '—';
  const checked = Date.parse(progress.checkedAt);
  const extra = parkingActive(progress) && progress.parkingStartedAt && Number.isFinite(checked) ? Math.max(0, (now - checked) / 1000) : 0;
  return durationText(progress.parkingSeconds + extra);
}
export function tripDistance(progress?: TripProgress): string {
  return progress?.distanceMeters != null && Number.isFinite(progress.distanceMeters) ? `${(progress.distanceMeters / 1000).toFixed(2)} km` : '—';
}
