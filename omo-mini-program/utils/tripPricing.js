// Keep the standalone Bridge and endTrip copies identical: each is deployed separately.
const PRICING_VERSION = 'v2_20261006_page';
const PARKING_FREE_MINUTES = 5;
const PARKING_UNIT_MINUTES = 5;
const PARKING_UNIT_PRICE = 8;

function timestamp(value) {
  if (value == null || value === '') return null;
  const result = new Date(value).getTime();
  return Number.isFinite(result) ? result : null;
}

function parkingSessionCharge(durationMs) {
  const minutes = Math.ceil(Math.max(0, Number(durationMs) || 0) / 60000);
  const billableMinutes = Math.max(0, minutes - PARKING_FREE_MINUTES);
  const blocks = Math.ceil(billableMinutes / PARKING_UNIT_MINUTES);
  return { minutes, billableMinutes, blocks, amount: blocks * PARKING_UNIT_PRICE };
}

function parkingCharges(runtime = {}, endAt = Date.now()) {
  runtime = runtime || {};
  const end = timestamp(endAt);
  const sessions = Array.isArray(runtime.parkingSessions) ? runtime.parkingSessions : [];
  const result = { minutes: 0, billableMinutes: 0, blocks: 0, amount: 0, completedAmount: 0, activeStartAt: null };
  const add = (start, finish, completed) => {
    if (start == null || finish == null || finish < start) return;
    const charge = parkingSessionCharge(finish - start);
    result.minutes += charge.minutes;
    result.billableMinutes += charge.billableMinutes;
    result.blocks += charge.blocks;
    result.amount += charge.amount;
    if (completed) result.completedAmount += charge.amount;
  };
  for (const session of sessions) {
    if (!session) continue;
    const start = timestamp(session.startAt);
    if (session.endAt != null && session.endAt !== '') {
      add(start, timestamp(session.endAt), true);
    } else if (runtime.isTempParking && start != null && end != null && start <= end) {
      // The most recent open session is authoritative, rather than lastUpdateAt,
      // which also changes on periodic distance/location sync.
      if (result.activeStartAt == null || start > result.activeStartAt) result.activeStartAt = start;
    }
  }
  if (runtime.isTempParking && result.activeStartAt == null) {
    const legacyStart = timestamp(runtime.lastUpdateAt);
    if (legacyStart != null && end != null && legacyStart <= end) result.activeStartAt = legacyStart;
  }
  if (result.activeStartAt != null) add(result.activeStartAt, end, false);
  return result;
}

// The simulated and ordinary non-cash flows display this same fare breakdown.
function calculateTripFees(durationMs, distanceMeters, runtime, endTime) {
  const minutes = Math.ceil(durationMs / 60000);
  const extraKm = Math.max(0, distanceMeters / 1000 - 1.5);
  const extraUnits = Math.ceil(extraKm);
  const parking = parkingCharges(runtime, endTime);
  const timeFee = { unitPrice: 0.5, minutesRaw: durationMs / 60000, minutesCeil: minutes, amount: minutes * 0.5 };
  const distanceFee = {
    baseFee: 10, baseKm: 1.5, extraKmRaw: extraKm, extraKmCeil: extraUnits,
    unitPrice: 5, amount: 10 + extraUnits * 5
  };
  const parkingFee = {
    unitPrice: PARKING_UNIT_PRICE, blockMin: PARKING_UNIT_MINUTES, freeMinutesPerSession: PARKING_FREE_MINUTES,
    minutesCeil: parking.minutes, billableMinutes: parking.billableMinutes,
    blocksRaw: parking.billableMinutes / PARKING_UNIT_MINUTES, blocksCeil: parking.blocks, amount: parking.amount
  };
  return { timeFee, distanceFee, parkingFee, total: timeFee.amount + distanceFee.amount + parkingFee.amount };
}

module.exports = { calculateTripFees, PRICING_VERSION, PARKING_FREE_MINUTES, PARKING_UNIT_MINUTES, PARKING_UNIT_PRICE, parkingSessionCharge, parkingCharges };
