const fs = require('node:fs');
const assert = require('node:assert/strict');
const billing = require('../../omo-mqtt-bridge/billingEvidence');
const { settlementAmounts, RULES_VERSION } = require('../../omo-mqtt-bridge/paymentService');
const { PRICING_VERSION } = require('../../omo-mqtt-bridge/tripPricing');
function replaySettlement({ settlement, samples }) {
  const e = settlement.billingEvidence;
  if (!e || e.version !== billing.VERSION || e.pricingVersion !== PRICING_VERSION || e.rulesVersion !== RULES_VERSION) throw new Error('Unsupported or missing billing evidence version');
  const { sha256, ...body } = e;
  assert.equal(billing.digest(body), sha256, 'Billing evidence digest mismatch');
  const i = e.inputs;
  const policy = billing.meterPolicy({ PAYMENT_ODOMETER_VERIFIED: 'true', PAYMENT_ODOMETER_FIELD: i.meterPolicy.field,
    PAYMENT_ODOMETER_MAX_SPEED_MPS: i.meterPolicy.maxSpeedMps, PAYMENT_ODOMETER_MAX_GAP_MS: i.meterPolicy.maxGapMs,
    PAYMENT_ODOMETER_EVIDENCE_REF: i.meterPolicy.reference });
  assert.deepEqual(i.meterPolicy, policy);
  assert.ok(Array.isArray(samples) && samples.length === i.sampleCount && samples.length > 0, 'Incomplete telemetry export');
  // Export order does not matter; gaps, duplicates and modified readings do.
  const ordered = samples.slice().sort((a, b) => a.sequence - b.sequence);
  let previousHash = '', distance = 0;
  ordered.forEach((s, index) => {
    assert.equal(s.sequence, index);
    assert.equal(s.runtimeId, ordered[0].runtimeId);
    assert.equal(s.previousHash, previousHash);
    const entry = { runtimeId: s.runtimeId, sequence: s.sequence, previousHash: s.previousHash, sample: s.sample };
    assert.equal(billing.digest(entry), s.sha256, 'Meter chain digest mismatch');
    billing.meterSample({ statusInfo: { [policy.field]: s.sample.reading }, lastReportAt: s.sample.sampleAt }, policy, s.sample.receivedAt);
    if (index) billing.validateStep(ordered[index - 1].sample, s.sample, policy);
    previousHash = s.sha256;
  });
  assert.equal(previousHash, i.sampleChainHash);
  assert.deepEqual(ordered[0].sample, i.odometerStart);
  // The settlement records its own observation time; compare the source reading/time.
  assert.equal(ordered.at(-1).sample.sampleAt, i.odometerEnd.sampleAt);
  assert.equal(ordered.at(-1).sample.reading, i.odometerEnd.reading);
  assert.ok(i.odometerStart.sampleAt <= i.startAt && i.endAt >= i.odometerEnd.sampleAt && i.endAt - i.odometerEnd.sampleAt <= policy.maxGapMs);
  distance = ordered.at(-1).sample.reading - ordered[0].sample.reading;
  assert.equal(distance, i.distanceMeters);
  const amounts = settlementAmounts({ startTime: i.startAt }, { trustedDistanceMeters: distance, parkingSessions: i.parkingSessions, isTempParking: false }, i.endAt);
  assert.deepEqual(amounts, e.amounts, 'Recalculated charge mismatch');
  assert.equal(settlement.depositAmountFen, 20000);
  assert.equal(settlement.originalAmountCents, amounts.totalFen);
  assert.equal(settlement.total, amounts.totalFen / 100);
  assert.equal(settlement.refundAmount, amounts.refundFen / 100);
  assert.equal(settlement.extraPayAmountFen, 0);
  assert.deepEqual(settlement.fee, { total: amounts.totalFen / 100,
    timeFee: { amount: amounts.timeFen / 100 }, distanceFee: { amount: amounts.distanceFen / 100 }, parkingFee: { amount: amounts.parkingFen / 100 } });
  assert.equal(settlement.rawAmountFen, amounts.rawFen);
  assert.equal(settlement.capDiscountFen, amounts.capDiscountFen);
  assert.equal(settlement.refundAmountFen, amounts.refundFen);
  return { verified: true, databaseModified: false, sampleCount: samples.length, distanceMeters: distance, amounts };
}
if (require.main === module) {
  try { if (process.argv.length !== 3) throw new Error('Usage: node scripts/payment/replay-settlement.js <restricted-settlement-and-samples.json>');
    console.log(JSON.stringify(replaySettlement(JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))), null, 2));
  } catch (err) { console.error(err.message); process.exitCode = 1; }
}
module.exports = { replaySettlement };
