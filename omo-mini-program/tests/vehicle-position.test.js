const test = require('node:test');
const assert = require('node:assert/strict');
const { parsePosition } = require('../utils/vehiclePosition');
const { acceptSampleTimestamp } = require('../../omo-mqtt-bridge/telemetryPolicy');
const now = 1791943200000;
const sample = { code: 0, data: { positionGcj02: { latitude: 28, longitude: 112 }, lastReportAt: now, statusInfo: { latitude: 1, longitude: 2, speed: 7.2, telemetrySpeedUnit: 'kph', coordSystem: 'gcj02' } } };
test('display coordinate takes precedence over raw nested position and speed is in m/s', () => {
  const position = parsePosition(sample, now);
  assert.equal(position.latitude, 28);
  assert.equal(position.longitude, 112);
  assert.equal(position.speed, 2);
});
test('missing, stale, future, unknown-coordinate and reordered samples are rejected', () => {
  for (const timestamp of [null, '', 0, now - 60001, now + 5001]) assert.equal(parsePosition({ ...sample, data: { ...sample.data, lastReportAt: timestamp } }, now), null);
  assert.equal(parsePosition(sample, now, now + 1), null);
  assert.equal(parsePosition({ code: 409, data: sample.data }, now), null);
  assert.equal(parsePosition({ ...sample, data: { ...sample.data, coordSystem: 'wgs84' } }, now), null);
  assert.equal(parsePosition({ ...sample, data: { ...sample.data, positionGcj02: { latitude: null, longitude: 181 } } }, now), null);
  assert.equal(parsePosition({ data: { latitude: 28, longitude: 112, updatedAt: now } }, now), null);
});
test('server does not invent a sample time or replace newer telemetry with duplicate/older samples', () => {
  for (const value of [null, '', 0, now - 1, now, now + 5001]) assert.equal(acceptSampleTimestamp(value, now, now), false);
  assert.equal(acceptSampleTimestamp(now + 1, now, now), true);
});
