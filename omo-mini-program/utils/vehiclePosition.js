// Position age is based on the device sample, never the HTTP receive time.
function timestampMillis(value) {
  if (value instanceof Date) return value.getTime();
  if (value && typeof value === 'object') {
    if (value.$date) return timestampMillis(value.$date);
    if (Number.isFinite(value._seconds)) return value._seconds * 1000 + (value._nanoseconds || 0) / 1e6;
  }
  if (value === null || value === undefined || value === '') return 0;
  const numeric = Number(value);
  if (Number.isFinite(numeric)) return numeric;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function number(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return NaN;
  return Number(value);
}

function parsePosition(raw, now = Date.now(), lastTimestamp = 0) {
  if (!raw || (Object.prototype.hasOwnProperty.call(raw, 'code') && String(raw.code) !== '0')) return null;
  const vehicle = raw.data || raw;
  const status = vehicle.statusInfo || (typeof vehicle.status === 'object' ? vehicle.status : {}) || {};
  const packet = vehicle.latestPayload || {};
  const nested = packet.payload || {};
  const point = vehicle.positionGcj02 || {};
  const latitude = number(point.latitude ?? vehicle.lat ?? vehicle.latitude ?? status.latitude ?? nested.latitude);
  const longitude = number(point.longitude ?? vehicle.lng ?? vehicle.longitude ?? status.longitude ?? nested.longitude);
  const timestamp = timestampMillis(vehicle.lastReportAt ?? status.timestamp ?? packet.header?.timestamp ?? nested.timestamp);
  const coordSystem = vehicle.coordSystem || status.coordSystem || nested.coordSystem;
  if (coordSystem && coordSystem !== 'gcj02') return null;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180 || (latitude === 0 && longitude === 0)) return null;
  if (timestamp <= 0 || timestamp < lastTimestamp || now - timestamp > 60000 || timestamp - now > 5000) return null;
  const rawSpeed = number(status.speed ?? nested.speed ?? vehicle.speed);
  const unit = status.telemetrySpeedUnit || nested.telemetrySpeedUnit || vehicle.telemetrySpeedUnit;
  const speed = unit === 'mps' ? rawSpeed : unit === 'kph' ? rawSpeed / 3.6 : 0;
  return { latitude, longitude, timestamp, speed: Number.isFinite(speed) ? speed : 0, ageMs: Math.max(0, now - timestamp) };
}

module.exports = { parsePosition, timestampMillis };
