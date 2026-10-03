import type { Coordinate, Vehicle } from '@/types/domain';

export const HEARTBEAT_STALE_AFTER_MS = 5 * 60_000;
const FUTURE_CLOCK_TOLERANCE_MS = 60_000;

export function hasValidPosition(position?: Coordinate | null): position is Coordinate {
  return Boolean(position
    && Number.isFinite(position.latitude) && Number.isFinite(position.longitude)
    && Math.abs(position.latitude) <= 90 && Math.abs(position.longitude) <= 180
    && (position.latitude !== 0 || position.longitude !== 0));
}

export function formatPosition(position?: Coordinate | null): string {
  return hasValidPosition(position)
    ? `${position.longitude.toFixed(6)}, ${position.latitude.toFixed(6)}`
    : '暂无有效位置';
}

export function vehicleTelemetry(vehicle: Pick<Vehicle, 'heartbeatAt' | 'positionGcj02'>, now = Date.now()) {
  const heartbeatAt = Date.parse(vehicle.heartbeatAt);
  const heartbeatState = !Number.isFinite(heartbeatAt) || heartbeatAt > now + FUTURE_CLOCK_TOLERANCE_MS
    ? 'unknown'
    : now - heartbeatAt > HEARTBEAT_STALE_AFTER_MS ? 'stale' : 'fresh';
  const heartbeatLabel = heartbeatState === 'fresh' ? '心跳正常'
    : heartbeatState === 'stale' ? '心跳过期' : '心跳时间异常';
  const validPosition = hasValidPosition(vehicle.positionGcj02);
  return { heartbeatState, heartbeatLabel, validPosition, needsReview: heartbeatState !== 'fresh' || !validPosition };
}
