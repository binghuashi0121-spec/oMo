const { canEnterTrip } = require('./paymentFlow');
const { isReservedSimulationVehicleId } = require('./simulationContext');

// Display-only handoff. Never persisted as payment evidence or used to permit travel.
const SEEN_KEY = 'omoPaymentSuccessNoticeSeen';
const TTL = 5 * 60 * 1000;
function eligible(payment) {
  if (!canEnterTrip(payment) || !payment.paymentId || payment.refundStatus) return false;
  const trip = payment.trip;
  const vehicle = trip.ugvID || trip.vehicleId;
  if (!vehicle || (payment.ugvID && payment.ugvID !== vehicle)) return false;
  return ![payment, trip].some(value => value.isSimulation || value.simulation || value.isMock ||
    isReservedSimulationVehicleId(value.ugvID) || isReservedSimulationVehicleId(value.vehicleId));
}

function createPaymentSuccessNotice({ now = Date.now } = {}) {
  let pending = null;
  const seen = new Set();
  function wasSeen(id, platform) {
    try {
      const saved = platform.getStorageSync(SEEN_KEY);
      if (Array.isArray(saved)) saved.filter(value => typeof value === 'string').forEach(value => seen.add(value));
    } catch (_) { /* A failed preference read cannot interrupt the original trip flow. */ }
    return seen.has(id);
  }
  return {
    queue(payment, platform) {
      pending = null;
      if (!eligible(payment) || wasSeen(payment.paymentId, platform)) return null;
      pending = { paymentId: payment.paymentId, tripId: payment.trip.tripId,
        vehicleId: payment.trip.ugvID || payment.trip.vehicleId, status: payment.trip.status, at: now() };
      return pending;
    },
    clear(ticket) { if (ticket && ticket === pending) pending = null; },
    take(tripId, vehicleId, status, platform) {
      if (!pending) return false;
      if (now() - pending.at > TTL || now() < pending.at) { pending = null; return false; }
      if (pending.tripId !== tripId || pending.vehicleId !== vehicleId || pending.status !== status) return false;
      const id = pending.paymentId;
      pending = null;
      if (wasSeen(id, platform)) return false;
      seen.add(id);
      while (seen.size > 100) seen.delete(seen.values().next().value);
      try { platform.setStorageSync(SEEN_KEY, [...seen]); } catch (_) { /* In-memory suppression remains. */ }
      return true;
    }
  };
}

const paymentSuccessNotice = createPaymentSuccessNotice();
module.exports = { eligible, createPaymentSuccessNotice, paymentSuccessNotice };
