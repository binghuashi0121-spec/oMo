import type { Vehicle, VehicleCommunication } from '@/types/domain';
import { shanghaiTime } from './format';

export const communicationLabels = { fresh: '通信正常', delayed: '通信延迟', offline: '通信离线', unknown: '通信未知' };
export function reportedAt(vehicle: Vehicle): string | null {
  return vehicle.communication ? vehicle.communication.reportedAt : vehicle.heartbeatAt || null;
}
export function communicationState(vehicle: Vehicle, now = Date.now()): VehicleCommunication['state'] {
  const value = reportedAt(vehicle);
  const timestamp = value ? Date.parse(value) : Number.NaN;
  if (!Number.isFinite(timestamp) || timestamp <= 0 || timestamp > now + 5000) return 'unknown';
  const age = Math.max(0, now - timestamp);
  if (age > 300_000) return 'offline';
  if (age > 60_000) return 'delayed';
  return 'fresh';
}
export function hasPosition(vehicle: Vehicle): boolean {
  const point = vehicle.positionGcj02;
  return vehicle.telemetryQuality?.positionKnown !== false && Boolean(point)
    && Number.isFinite(point.latitude) && Number.isFinite(point.longitude)
    && Math.abs(point.latitude) <= 90 && Math.abs(point.longitude) <= 180 && (point.latitude !== 0 || point.longitude !== 0);
}
export function batteryText(vehicle: Vehicle): string {
  return vehicle.telemetryQuality?.batteryKnown === false || !Number.isFinite(vehicle.batteryPercent) ? '—' : `${Math.round(vehicle.batteryPercent)}%`;
}
export function speedText(vehicle: Vehicle): string {
  return vehicle.telemetryQuality?.speedKnown === false || !Number.isFinite(vehicle.speedKph) ? '—' : `${Number(vehicle.speedKph.toFixed(1))} km/h`;
}
export function reportText(vehicle: Vehicle): string {
  const value = reportedAt(vehicle);
  return value && Number.isFinite(Date.parse(value)) ? `${shanghaiTime(value)} 上报` : '上报时间未知';
}
