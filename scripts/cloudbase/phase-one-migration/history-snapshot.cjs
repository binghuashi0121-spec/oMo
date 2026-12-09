'use strict';

const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { linkSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const path = require('node:path');

const { SOURCE_ENV } = require('./migration-environments.cjs');
const COLLECTIONS = ['scenic_areas', 'vehicles', 'trips', 'trip_runtime', 'trip_settlements',
  'payment_orders', 'payment_transactions', 'payment_refunds'];
const TIMESTAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/;

// Each capture directory contains manifest.json (sourceEnvId, queryScope, startedAt,
// finishedAt, collectionCounts) and a <collection>.pages.json file for each collection.
// Each page file is an array of unmodified RunCommands responses, one QUERY per page.
// Capture independently paginated, exhausted reads with a scope that includes late-linked rows.
// The archive file is source evidence for import review. Use --historical-orders
// to write a separate JSON array containing only the Web read model.

function parseEjson(raw) {
  return JSON.parse(raw, (_key, value) => {
    if (typeof value === 'number') {
      assert(Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value)),
        'raw JSON contains an unsafe number; capture it as canonical EJSON');
    }
    return value;
  });
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
}

function digest(value) {
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
}

function key(value) {
  if (typeof value === 'string' && value.length) return value;
  const objectId = value?.$oid;
  return typeof objectId === 'string' && /^[0-9a-f]{24}$/i.test(objectId) ? objectId.toLowerCase() : null;
}

function instant(value) {
  const raw = value?.$date ?? value;
  if (typeof raw === 'string' && TIMESTAMP.test(raw)) return Date.parse(raw);
  const wrapped = raw?.$numberLong ?? raw?.$numberInt;
  const numeric = wrapped ?? raw;
  return (typeof numeric === 'number' || ((wrapped !== undefined || value?.$date !== undefined) && /^-?\d+$/.test(numeric))) &&
    Number.isSafeInteger(Number(numeric)) ? Number(numeric) : NaN;
}

function fen(value) {
  const raw = value?.$numberInt ?? value?.$numberLong ?? value;
  if (typeof raw !== 'number' && !(raw !== value && typeof raw === 'string' && /^\d+$/.test(raw))) return NaN;
  const result = Number(raw);
  return Number.isSafeInteger(result) && result >= 0 ? result : NaN;
}

function sameWhenPresent(row, field, expected) {
  return row[field] === undefined || row[field] === null || key(row[field]) === expected;
}

function existsBefore(row, cutoff) {
  return ['createdAt', 'createTime', '_createTime', 'updatedAt', 'updateTime', '_updateTime', 'lastUpdateAt']
    .every(field => row[field] == null || instant(row[field]) <= cutoff);
}

function readRunCommands(pages, requestIds = new Set()) {
  assert(Array.isArray(pages) && pages.length > 0, 'expected an array of raw RunCommands responses');
  return pages.flatMap(page => {
    const response = page.Response ?? page;
    assert(!response.Error && typeof response.RequestId === 'string' && response.RequestId &&
      Array.isArray(response.Data) && response.Data.length === 1,
      'expected one successful read command per response');
    assert(!requestIds.has(response.RequestId), 'capture reused a RunCommands response');
    requestIds.add(response.RequestId);
    const raw = response.Data[0];
    assert(typeof raw === 'string', 'expected RunCommands Data as original strings');
    const result = parseEjson(raw);
    const cursor = result?.cursor;
    if (cursor?.id != null) assert([0, '0'].includes(cursor.id?.$numberLong ?? cursor.id), 'RunCommands page left an open cursor');
    const rows = Array.isArray(result) ? result : cursor?.firstBatch;
    assert(Array.isArray(rows), 'unrecognized RunCommands query shape');
    return rows.map(row => typeof row === 'string' ? parseEjson(row) : row);
  });
}

function loadCapture(directory) {
  const manifest = parseEjson(readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
  const requestIds = new Set();
  const collections = Object.fromEntries(COLLECTIONS.map(collection => {
    const raw = readFileSync(path.join(directory, `${collection}.pages.json`), 'utf8');
    return [collection, readRunCommands(parseEjson(raw), requestIds)];
  }));
  return { manifest, collections, requestIds };
}

function validateCapture({ manifest, collections }, sourceEnv, cutoff) {
  assert.equal(manifest.sourceEnvId, sourceEnv, 'capture environment mismatch');
  assert(typeof manifest.queryScope === 'string' && manifest.queryScope.trim(), 'capture requires the read query scope');
  const started = instant(manifest.startedAt);
  const finished = instant(manifest.finishedAt);
  assert(Number.isFinite(started) && Number.isFinite(finished) && cutoff <= started && started <= finished,
    'capture window must be dated and at or after the cutoff');
  const sorted = Object.fromEntries(COLLECTIONS.map(collection => {
    const rows = collections[collection];
    assert(Array.isArray(rows) && rows.length === manifest.collectionCounts?.[collection], `${collection} count mismatch`);
    const ids = new Set();
    for (const row of rows) {
      const id = key(row?._id);
      assert(id && !ids.has(id), `${collection} has a missing or duplicate document ID`);
      ids.add(id);
    }
    const records = [...rows].sort((one, other) => key(one._id) < key(other._id) ? -1 : 1);
    return [collection, records];
  }));
  return { started, finished, sorted, captureDigest: digest(sorted),
    observed: { startedAt: new Date(started).toISOString(), finishedAt: new Date(finished).toISOString(),
      collectionCounts: Object.fromEntries(COLLECTIONS.map(name => [name, sorted[name].length])) } };
}

function index(rows, identify) {
  const groups = new Map();
  for (const row of rows) {
    const id = identify(row);
    if (!id) continue;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(row);
  }
  return groups;
}

function single(rows) {
  return rows?.length === 1 ? rows[0] : null;
}

function displayText(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function tripEnd(trip) {
  return trip.endAt ?? trip.endTime ?? (trip.status === 'cancelled' ? trip.cancelTime : undefined);
}

function isoTimestamp(raw) {
  const time = new Date(instant(raw));
  if (!Number.isFinite(time.getTime())) return undefined;
  const iso = time.toISOString();
  return TIMESTAMP.test(iso) ? iso : undefined;
}

function historicalOrder(trip, scenic, vehicle, payment, refund, paidFen) {
  const _id = key(trip._id);
  const scenicAreaId = key(trip.scenicAreaId);
  const endAt = isoTimestamp(tripEnd(trip));
  assert(_id && _id === _id.trim() && _id.length <= 128 && scenicAreaId && scenicAreaId.trim() && endAt,
    'legacy order is incompatible with the Web read model');
  const start = isoTimestamp(trip.startAt ?? trip.startTime);
  const scenicAreaName = displayText(trip.scenicAreaName) ?? displayText(scenic.name);
  const vehicleNo = displayText(trip.vehicleNo) ?? displayText(trip.ugvID) ??
    displayText(vehicle.vehicleNo) ?? displayText(vehicle.ugvID);
  return {
    _id,
    orderNo: displayText(trip.orderNo) ?? displayText(trip.tripNo) ?? _id,
    scenicAreaId,
    ...(scenicAreaName && { scenicAreaName }),
    ...(vehicleNo && { vehicleNo }),
    status: trip.status,
    ...(start && start <= endAt && { startAt: start }),
    endAt,
    paymentStatus: 'paid',
    refundStatus: refund ? 'success' : 'none',
    paidAmountCents: paidFen,
    // The old refund payload keeps the order refund amount. It does not keep the payer refund amount.
    ...(!refund && { refundedAmountCents: 0 }),
    currency: payment.currency
  };
}

function classify(trip, lookups, cutoff) {
  const tripId = key(trip._id);
  const closed = trip.status === 'cancelled';
  if (trip.status !== 'completed' && !closed) return { reason: 'trip_not_terminal' };
  if (trip.simulation === true || trip.isDemo === true) return { reason: 'simulated_trip' };

  const payment = single(lookups.paymentsByTrip.get(tripId));
  if (payment?.kind === 'payment_acceptance') return { reason: 'payment_acceptance' };
  if (!payment || payment.status !== 'success' || payment.provider !== 'wechat' ||
      ![undefined, null, 'deposit'].includes(payment.kind) || key(payment._id) !== key(trip.paymentId)) {
    return { reason: 'wechat_payment_unverified' };
  }
  const paymentId = key(payment._id);
  const vehicleId = key(trip.vehicleId);
  const scenicAreaId = key(trip.scenicAreaId);
  const vehicle = single(lookups.vehicles.get(vehicleId));
  const scenic = single(lookups.scenic.get(scenicAreaId));
  const runtime = lookups.runtimeByTrip.get(tripId) || [];
  const settlements = lookups.settlementsByTrip.get(tripId) || [];
  const settlement = single(settlements);
  const mapping = single(lookups.mappingsByPayment.get(paymentId));
  const refunds = lookups.refundsByPayment.get(paymentId) || [];
  const refund = single(refunds);
  const { appId, mchId, currency, transactionId, outTradeNo } = payment;
  if (![appId, mchId, currency, transactionId, outTradeNo].every(item => typeof item === 'string' && item.trim()) ||
      currency !== 'CNY' || lookups.trades.get(JSON.stringify([mchId, outTradeNo]))?.length !== 1 ||
      lookups.transactions.get(JSON.stringify([mchId, transactionId]))?.length !== 1) {
    return { reason: 'payment_origin_or_identifiers_unverified' };
  }
  if (!vehicle || !scenic || !sameWhenPresent(vehicle, 'scenicAreaId', scenicAreaId) ||
      !runtime.some(row => key(row._id) === key(trip.runtimeId)) || !mapping ||
      mapping.transactionId !== transactionId || mapping.mchId !== mchId ||
      !sameWhenPresent(mapping, 'appId', appId) || !sameWhenPresent(mapping, 'currency', currency) ||
      !sameWhenPresent(trip, 'transactionId', transactionId) ||
      [trip, payment, ...runtime, ...settlements, ...refunds].some(row =>
        !sameWhenPresent(row, 'scenicAreaId', scenicAreaId) || !sameWhenPresent(row, 'vehicleId', vehicleId))) {
    return { reason: 'order_relationship_unverified' };
  }
  if ((!closed && (!settlement || key(settlement._id) !== key(trip.settleId) || settlement.paymentStatus !== 'paid' ||
       key(settlement.paymentId) !== paymentId || settlement.transactionId !== transactionId ||
       !sameWhenPresent(settlement, 'orderId', tripId))) ||
      (closed && (settlements.length || trip.settleId))) return { reason: 'settlement_unverified' };

  const faceFen = fen(payment.amountFen);
  const paidFen = fen(payment.payerAmountFen);
  const refundOrderFen = refund ? fen(refund.amountFen) : 0;
  const comparisons = [[trip.depositAmountFen, faceFen], [trip.payerAmountFen, paidFen],
    [settlement?.depositAmountFen, faceFen], [settlement?.payerDepositAmountFen, paidFen],
    [trip.originalAmountCents, faceFen - refundOrderFen], [settlement?.originalAmountCents, faceFen - refundOrderFen]];
  if (![faceFen, paidFen, refundOrderFen].every(Number.isSafeInteger) || faceFen <= 0 ||
      paidFen > faceFen || refundOrderFen > faceFen ||
      !comparisons.every(([recorded, expected]) => recorded == null || fen(recorded) === expected)) {
    return { reason: 'amount_unverified' };
  }
  if (refunds.length > 1 || (refund && (refund.status !== 'success' || payment.refundStatus !== 'success' ||
      refundOrderFen <= 0 || key(refund._id) !== key(payment.refundId) || key(refund.tripId) !== tripId ||
      refund.transactionId !== transactionId || refund.outTradeNo !== outTradeNo ||
      !key(refund.outRefundNo) || !key(refund.refundId) || refund.outRefundNo !== key(refund._id) ||
      !sameWhenPresent(refund, 'appId', appId) || !sameWhenPresent(refund, 'mchId', mchId) ||
      !sameWhenPresent(refund, 'currency', currency) || fen(refund.totalFen) !== faceFen)) ||
      (!refund && (payment.refundId || ![undefined, null, 'none'].includes(payment.refundStatus))) ||
      (closed && refundOrderFen !== faceFen) ||
      (settlement && (fen(settlement.refundAmountFen) !== refundOrderFen ||
         settlement.settlementStatus !== (refund ? 'refunded' : 'completed') ||
         settlement.refundStatus !== (refund ? 'success' : 'none') ||
         (refund && key(settlement.refundId) !== key(refund._id))))) {
    return { reason: 'refund_or_final_status_unverified' };
  }
  const terminalEvents = [tripEnd(trip), payment.paidAt];
  if (settlement) terminalEvents.push(settlement.settledAt);
  if (refund) terminalEvents.push(refund.successAt);
  if (!terminalEvents.every(value => instant(value) <= cutoff) ||
      ![trip, payment, ...settlements, ...refunds, ...runtime, mapping, scenic, vehicle]
        .every(row => existsBefore(row, cutoff))) {
    return { reason: 'outside_cutoff_or_time_unverified' };
  }
  return { rows: { trips: [trip], trip_runtime: runtime, trip_settlements: settlements,
    payment_orders: [payment], payment_transactions: [mapping], payment_refunds: refunds },
  amounts: { appId, mchId, currency, faceFen, paidFen, refundOrderFen },
  history: historicalOrder(trip, scenic, vehicle, payment, refund, paidFen) };
}

function buildSnapshot(first, second, cutoffLabel, sourceEnv = SOURCE_ENV) {
  const cutoff = instant(cutoffLabel);
  assert(typeof cutoffLabel === 'string' && Number.isFinite(cutoff), 'cutoff must include a timezone');
  if (first.requestIds && second.requestIds) {
    assert([...first.requestIds].every(id => !second.requestIds.has(id)), 'the second capture reuses the first read');
  }
  const one = validateCapture(first, sourceEnv, cutoff);
  const two = validateCapture(second, sourceEnv, cutoff);
  assert(one.finished <= two.started && one.started < two.started, 'captures must be independent and chronological');
  assert.equal(first.manifest.queryScope, second.manifest.queryScope, 'capture read scopes differ');
  assert.equal(one.captureDigest, two.captureDigest, 'captures differ; re-read before selecting migration records');

  const rows = two.sorted;
  const lookups = {
    scenic: index(rows.scenic_areas, row => key(row.id ?? row.scenicAreaId ?? row._id)),
    vehicles: index(rows.vehicles, row => key(row._id)),
    runtimeByTrip: index(rows.trip_runtime, row => key(row.tripId)),
    settlementsByTrip: index(rows.trip_settlements, row => key(row.tripId ?? row.orderId)),
    paymentsByTrip: index(rows.payment_orders, row => key(row.tripId)),
    mappingsByPayment: index(rows.payment_transactions, row => key(row.paymentId)),
    refundsByPayment: index(rows.payment_refunds, row => key(row.paymentId)),
    trades: index(rows.payment_orders, row => JSON.stringify([row.mchId, row.outTradeNo])),
    transactions: index(rows.payment_orders, row => JSON.stringify([row.mchId, row.transactionId]))
  };
  const documents = Object.fromEntries(COLLECTIONS.map(collection => [collection, []]));
  documents.scenic_areas = rows.scenic_areas.filter(row => existsBefore(row, cutoff));
  documents.vehicles = rows.vehicles.filter(row => existsBefore(row, cutoff) &&
    !!single(lookups.scenic.get(key(row.scenicAreaId))));
  const historicalOrders = [];
  const exclusions = {};
  const totals = new Map();
  for (const trip of rows.trips) {
    const result = classify(trip, lookups, cutoff);
    if (result.reason) {
      exclusions[result.reason] = (exclusions[result.reason] ?? 0) + 1;
      continue;
    }
    for (const [name, group] of Object.entries(result.rows)) documents[name].push(...group);
    historicalOrders.push(result.history);
    const { appId, mchId, currency, faceFen, paidFen, refundOrderFen } = result.amounts;
    const origin = JSON.stringify([appId, mchId, currency]);
    if (!totals.has(origin)) totals.set(origin, { appId, mchId, currency, faceFen: 0, paidFen: 0, refundOrderFen: 0 });
    const sum = totals.get(origin);
    for (const [field, amount] of Object.entries({ faceFen, paidFen, refundOrderFen })) {
      sum[field] += amount;
      assert(Number.isSafeInteger(sum[field]), 'payment sum exceeds safe integer range');
    }
  }
  for (const [name, records] of Object.entries(documents)) {
    assert(new Set(records.map(row => key(row._id))).size === records.length, `${name} has a shared or ambiguous dependency`);
  }
  const counts = Object.fromEntries(COLLECTIONS.map(name => [name, documents[name].length]));
  const excludedPaymentAcceptances = rows.payment_orders.filter(row => row.kind === 'payment_acceptance').length;
  return { manifest: { stage: 'archive-candidate', sourceEnvId: sourceEnv, cutoff: new Date(cutoff).toISOString(),
    queryScope: first.manifest.queryScope, captureWindows: [one.observed, two.observed], captureDigest: one.captureDigest,
    evidence: 'two matching bounded reads; no transactional snapshot or merchant bill verification',
    collectionCounts: counts, excludedTrips: exclusions, excludedPaymentAcceptances,
    paymentTotalsBySource: [...totals.values()], selectedDigest: digest(documents),
    historicalOrdersCount: historicalOrders.length, historicalOrdersDigest: digest(historicalOrders) },
  documents, historicalOrders };
}

function saveExclusive(filename, report) {
  const content = JSON.stringify(canonical(report), null, 2) + '\n';
  const staging = `${filename}.${randomUUID()}.partial`;
  try {
    writeFileSync(staging, content, { flag: 'wx', mode: 0o600 });
    try {
      linkSync(staging, filename);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      assert(readFileSync(filename, 'utf8') === content, 'output path already contains a different candidate');
    }
  } finally {
    rmSync(staging, { force: true });
  }
}

module.exports = { COLLECTIONS, buildSnapshot, digest, loadCapture, parseEjson, readRunCommands, saveExclusive };

if (require.main === module) {
  const [firstDir, secondDir, cutoff, output, option, historyOutput, ...extra] = process.argv.slice(2);
  if (!output || extra.length || (option !== undefined && (option !== '--historical-orders' || !historyOutput))) {
    console.error('usage: node history-snapshot.cjs <first-capture-dir> <second-capture-dir> <cutoff-with-timezone> <archive.json> [--historical-orders <historical_orders.json>]');
    process.exitCode = 2;
  } else {
    try {
      assert(!historyOutput || path.resolve(historyOutput) !== path.resolve(output), 'archive and read model need separate files');
      const { manifest, documents, historicalOrders } = buildSnapshot(loadCapture(firstDir), loadCapture(secondDir), cutoff);
      saveExclusive(output, { manifest, documents });
      if (historyOutput) saveExclusive(historyOutput, historicalOrders);
      const { collectionCounts, excludedTrips, excludedPaymentAcceptances, selectedDigest, historicalOrdersCount } = manifest;
      console.log(JSON.stringify({ collectionCounts, excludedTrips, excludedPaymentAcceptances, selectedDigest, historicalOrdersCount }, null, 2));
    } catch (error) {
      // Malformed raw inputs can put document contents in SyntaxError messages.
      console.error(error instanceof SyntaxError ? 'Invalid JSON in source capture' : error.message);
      process.exitCode = 1;
    }
  }
}
