const { createHash } = require('node:crypto');
const VERSION = 'billing-evidence-v1';
const fail = () => { throw Object.assign(new Error('计费原始记录或供应方里程规则待核验'), { code: 'PAYMENT_MILEAGE_UNVERIFIED' }); };
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function meterPolicy(env) {
  const field = env.PAYMENT_ODOMETER_FIELD;
  const maxSpeedMps = Number(env.PAYMENT_ODOMETER_MAX_SPEED_MPS);
  const maxGapMs = Number(env.PAYMENT_ODOMETER_MAX_GAP_MS);
  const reference = env.PAYMENT_ODOMETER_EVIDENCE_REF;
  if (env.PAYMENT_ODOMETER_VERIFIED !== 'true' || !['total_metre', 'odom_metre'].includes(field) ||
      !Number.isFinite(maxSpeedMps) || maxSpeedMps <= 0 || !Number.isSafeInteger(maxGapMs) || maxGapMs <= 0 ||
      typeof reference !== 'string' || !reference.trim()) fail();
  return { field, unit: 'metre', resetPolicy: 'reject', maxSpeedMps, maxGapMs, reference };
}
function meterSample(vehicle, policy, receivedAt) {
  const reading = vehicle.statusInfo?.[policy.field], sampleAt = vehicle.lastReportAt;
  if (typeof reading !== 'number' || !Number.isFinite(reading) || reading < 0 || reading > Number.MAX_SAFE_INTEGER ||
      !Number.isSafeInteger(receivedAt) || !Number.isSafeInteger(sampleAt) || sampleAt <= 0 || sampleAt > receivedAt ||
      receivedAt - sampleAt > Math.min(60000, policy.maxGapMs)) fail();
  return { reading, sampleAt, receivedAt, field: policy.field };
}
function validateStep(previous, sample, policy) {
  const deltaMs = sample.sampleAt - previous.sampleAt, delta = sample.reading - previous.reading;
  if (sample.field !== policy.field || previous.field !== policy.field || deltaMs <= 0 || deltaMs > policy.maxGapMs ||
      delta < 0 || delta > policy.maxSpeedMps * deltaMs / 1000) fail();
  return delta;
}
function parkingInputs(runtime, startAt, endAt) {
  if (!Array.isArray(runtime.parkingSessions)) fail();
  let previousEnd = startAt;
  const sessions = runtime.parkingSessions.map((s, i, all) => {
    if (!s || s.startAt == null) fail();
    const start = new Date(s.startAt).getTime();
    const open = s.endAt == null;
    if (open && (!runtime.isTempParking || i !== all.length - 1)) fail();
    const end = open ? endAt : new Date(s.endAt).getTime();
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < previousEnd || end < start || end > endAt) fail();
    previousEnd = end;
    return { startAt: start, endAt: end };
  });
  if (Boolean(runtime.isTempParking) !== Boolean(runtime.parkingSessions.length && runtime.parkingSessions.at(-1).endAt == null)) fail();
  return sessions;
}
function buildEvidence({ trip, runtime, endAt, endSample, amounts, pricingVersion, rulesVersion }) {
  const startAt = new Date(trip.startTime).getTime();
  const inputs = { startAt, endAt, distanceMeters: runtime.trustedDistanceMeters,
    parkingSessions: parkingInputs(runtime, startAt, endAt), odometerStart: runtime.billingStartSample,
    odometerEnd: endSample, meterPolicy: runtime.billingMeterPolicy, sampleCount: runtime.billingSampleCount,
    sampleChainHash: runtime.billingChainHash };
  const evidence = { version: VERSION, pricingVersion, rulesVersion, inputs, amounts };
  return { ...evidence, sha256: digest(evidence) };
}
module.exports = { VERSION, fail, digest, meterPolicy, meterSample, validateStep, parkingInputs, buildEvidence };
