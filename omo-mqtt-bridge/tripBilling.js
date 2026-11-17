function originalCents(settlement) {
  const direct = settlement.originalAmountCents ?? settlement.totalAmountCents ?? settlement.amountCents;
  if (direct !== null && direct !== undefined && direct !== '' && Number.isFinite(Number(direct))) {
    return Math.round(Number(direct));
  }
  const yuan = settlement.totalFee ?? settlement.actualFee ?? settlement.amount ?? settlement.total ?? settlement.fee?.total ?? settlement.cost;
  return yuan !== null && yuan !== undefined && yuan !== '' && Number.isFinite(Number(yuan))
    ? Math.round(Number(yuan) * 100) : null;
}

async function readTripBilling(db, trip, suppliedSettlement) {
  let settlement = suppliedSettlement;
  if (settlement === undefined && trip.settleId) {
    const response = await db.collection('trip_settlements').doc(trip.settleId).get();
    settlement = Array.isArray(response.data) ? response.data[0] : response.data;
  }
  if (!settlement) return null;
  const amount = originalCents(settlement);
  if (amount === null) return null;
  const settlementId = settlement._id || trip.settleId;
  if (!settlementId) return null;
  const response = await db.collection('financial_adjustments').where({ settlementId }).limit(1000).get();
  if (!Array.isArray(response.data)) throw new Error('Billing adjustments unavailable');
  const rows = response.data;
  if (rows.length >= 1000) throw new Error('Billing adjustment limit exceeded');
  const adjustmentAmountCents = rows.reduce((sum, row) => {
    const value = Number(row.amountCents);
    if (!Number.isInteger(value)) throw new Error('Invalid billing adjustment');
    return sum + value;
  }, 0);
  return { originalAmountCents: amount, adjustmentAmountCents, effectiveAmountCents: amount + adjustmentAmountCents };
}

module.exports = { originalCents, readTripBilling };
