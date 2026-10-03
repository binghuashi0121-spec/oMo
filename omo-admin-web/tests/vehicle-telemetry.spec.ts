import { describe, expect, it } from 'vitest';
import { formatPosition, hasValidPosition, HEARTBEAT_STALE_AFTER_MS, vehicleTelemetry } from '../src/utils/vehicleTelemetry';

const now = Date.parse('2026-10-01T08:00:00Z');
const positionGcj02 = { longitude: 112.94684, latitude: 28.17047 };

describe('vehicle telemetry confidence', () => {
  it('keeps a recent heartbeat and valid location separate from business status', () => {
    expect(vehicleTelemetry({ heartbeatAt: new Date(now - 60_000).toISOString(), positionGcj02 }, now))
      .toMatchObject({ heartbeatState: 'fresh', validPosition: true, needsReview: false });
  });

  it('uses the same five-minute boundary as system diagnostics', () => {
    const at = (age: number) => vehicleTelemetry({ heartbeatAt: new Date(now - age).toISOString(), positionGcj02 }, now);
    expect(at(HEARTBEAT_STALE_AFTER_MS).heartbeatState).toBe('fresh');
    expect(at(HEARTBEAT_STALE_AFTER_MS + 1)).toMatchObject({ heartbeatState: 'stale', heartbeatLabel: '心跳过期', needsReview: true });
  });

  it('does not present missing, malformed or far-future timestamps as fresh', () => {
    for (const heartbeatAt of ['', 'invalid', new Date(now + 61_000).toISOString()]) {
      expect(vehicleTelemetry({ heartbeatAt, positionGcj02 }, now)).toMatchObject({ heartbeatState: 'unknown', needsReview: true });
    }
    expect(vehicleTelemetry({ heartbeatAt: new Date(now + 30_000).toISOString(), positionGcj02 }, now).heartbeatState).toBe('fresh');
  });

  it('rejects missing, zero-pair, non-finite and out-of-range locations', () => {
    for (const position of [undefined, null, { latitude: 0, longitude: 0 }, { latitude: NaN, longitude: 10 }, { latitude: 10, longitude: Infinity }, { latitude: 91, longitude: 10 }, { latitude: 10, longitude: -181 }]) {
      expect(hasValidPosition(position)).toBe(false);
      expect(formatPosition(position)).toBe('暂无有效位置');
    }
  });

  it('accepts valid points on the equator or prime meridian', () => {
    expect(hasValidPosition({ latitude: 0, longitude: 120 })).toBe(true);
    expect(hasValidPosition({ latitude: 30, longitude: 0 })).toBe(true);
    expect(formatPosition(positionGcj02)).toBe('112.946840, 28.170470');
  });
});
