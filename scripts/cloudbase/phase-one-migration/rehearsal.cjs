'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');

const { TARGET_ENV } = require('./migration-environments.cjs');
const TARGET_COLLECTION = 'omo_phase1_smoke';
const FIXTURE_ID = 'omo-phase1-synthetic-20261207-v1';
const fixturePath = path.join(__dirname, 'fixture.ejson');

function stableId(collection, originalId) {
  return createHash('sha256').update(JSON.stringify([FIXTURE_ID, collection, originalId])).digest('hex').slice(0, 24);
}

function buildFixture() {
  const scenicAreaId = 'SYNTHETIC_SCENIC_01';
  const vehicleId = 'SYNTHETIC_VEHICLE_01';
  const tripId = 'SYNTHETIC_TRIP_01';
  const runtimeId = 'SYNTHETIC_RUNTIME_01';
  const settleId = 'SYNTHETIC_SETTLEMENT_01';
  const paymentId = 'SYNTHETIC_PAYMENT_01';
  const outTradeNo = 'SYNTHETIC_TRADE_NO_01';
  const transactionId = 'SYNTHETIC_TRANSACTION_01';
  const outRefundNo = 'SYNTHETIC_REFUND_NO_01';
  const refundId = 'SYNTHETIC_WECHAT_REFUND_01';
  const merchant = { appId: 'SYNTHETIC_LEGACY_APPID', mchId: 'SYNTHETIC_LEGACY_MERCHANT', currency: 'CNY' };
  const identity = { scenicAreaId, vehicleId };
  const createdAt = new Date('2026-12-07T02:40:00.000Z');
  const endedAt = new Date('2026-12-07T03:00:00.000Z');
  const records = [
    ['scenic_areas', { _id: scenicAreaId, id: scenicAreaId, name: '合成演练景区', status: 'active', createdAt }],
    ['vehicles', {
      _id: vehicleId, name: '合成演练车辆', ugvID: vehicleId, vehicleNo: vehicleId, scenicAreaId,
      activeOrderId: null, activeReservationId: null, status: 'maintenance', createdAt
    }],
    ['trips', {
      _id: tripId, orderNo: tripId, ...identity, runtimeId, settleId,
      paymentId, transactionId, status: 'completed', paymentStatus: 'paid',
      depositAmountFen: 20000, payerAmountFen: 18000, effectiveAmountCents: 3000, createdAt, endTime: endedAt
    }],
    ['trip_runtime', {
      _id: runtimeId, tripId, ...identity, ugvID: vehicleId, trustedDistanceMeters: 1400, createdAt
    }],
    ['trip_settlements', {
      _id: settleId, tripId, orderId: tripId, ...identity, paymentId, transactionId,
      refundId: outRefundNo, paymentStatus: 'paid', settlementStatus: 'refunded', refundStatus: 'success',
      depositAmountFen: 20000, payerDepositAmountFen: 18000, effectiveAmountCents: 3000,
      refundAmountFen: 15000, createdAt, settledAt: endedAt
    }],
    ['payment_orders', {
      _id: paymentId, tripId, ...identity, ...merchant, outTradeNo, transactionId, refundId: outRefundNo,
      status: 'success', fulfillmentStatus: 'completed', refundStatus: 'success',
      amountFen: 20000, payerAmountFen: 18000, kind: 'deposit', createdAt
    }],
    ['payment_transactions', { _id: 'SYNTHETIC_TRANSACTION_MAPPING_01', ...merchant, paymentId, transactionId, createdAt }],
    ['payment_refunds', {
      _id: outRefundNo, ...identity, ...merchant, outTradeNo, transactionId, outRefundNo, refundId,
      paymentId, tripId, status: 'success', totalFen: 20000, amountFen: 15000, createdAt, successAt: endedAt
    }]
  ];
  return records.map(([sourceCollection, document]) => ({
    _id: stableId(sourceCollection, document._id),
    fixture: FIXTURE_ID,
    synthetic: true,
    sourceCollection,
    document
  }));
}

function encodeExtended(value) {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (Array.isArray(value)) return value.map(encodeExtended);
  if (value && typeof value === 'object') {
    if (typeof value.toHexString === 'function') return value.toHexString();
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, encodeExtended(v)]));
  }
  return value;
}

function parseFixture(raw) {
  const fixture = JSON.parse(raw, (key, value) =>
    value && typeof value === 'object' && Object.keys(value).length === 1 && typeof value.$date === 'string'
      ? new Date(value.$date)
      : value);
  assert.deepEqual(fixture, buildFixture(), 'fixture must exactly match the approved synthetic data');
  return fixture;
}

function projectStored(doc) {
  const { _openid, _createTime, _updateTime, ...businessFields } = doc;
  return encodeExtended(businessFields);
}

function assertSame(existing, expected) {
  try {
    assert.deepEqual(projectStored(existing), encodeExtended(expected));
  } catch {
    const error = new Error(`synthetic document conflict: ${expected.sourceCollection}/${expected._id}`);
    error.code = 'SYNTHETIC_KEY_CONFLICT';
    throw error;
  }
}

async function importBatch(store, records = buildFixture()) {
  assert.deepEqual(records, buildFixture(), 'only the exact synthetic fixture may be imported');
  const pending = [];
  for (const rec of records) {
    const existing = await store.read(rec._id);
    if (existing == null) pending.push(rec);
    else assertSame(existing, rec);
  }

  let inserted = 0;
  for (const rec of pending) {
    try {
      await store.insert(structuredClone(rec));
      inserted++;
    } catch (error) {
      // Another run could have inserted the same key after the read, or a response could have been lost.
      const existing = await store.read(rec._id).catch(() => null);
      if (existing == null) throw error;
      assertSame(existing, rec);
    }
  }
  return { inserted, unchanged: records.length - inserted };
}

function reconcile(records) {
  const byCollection = new Map(records.map(({ sourceCollection, document }) => [sourceCollection, document]));
  const scenic = byCollection.get('scenic_areas');
  const vehicle = byCollection.get('vehicles');
  const trip = byCollection.get('trips');
  const runtime = byCollection.get('trip_runtime');
  const settlement = byCollection.get('trip_settlements');
  const payment = byCollection.get('payment_orders');
  const transaction = byCollection.get('payment_transactions');
  const refund = byCollection.get('payment_refunds');
  assert.equal(byCollection.size, 8);
  assert.equal(vehicle.scenicAreaId, scenic._id);
  for (const doc of [trip, runtime, settlement, payment, refund]) {
    assert.equal(doc.scenicAreaId, scenic._id);
    assert.equal(doc.vehicleId, vehicle._id);
  }
  assert.equal(trip.status, 'completed');
  assert.equal(trip.runtimeId, runtime._id);
  assert.equal(trip.settleId, settlement._id);
  for (const doc of [runtime, settlement, payment, refund]) assert.equal(doc.tripId, trip._id);
  for (const doc of [trip, settlement, transaction, refund]) assert.equal(doc.paymentId, payment._id);
  for (const doc of [trip, settlement, transaction, refund]) assert.equal(doc.transactionId, payment.transactionId);
  for (const doc of [transaction, refund]) {
    for (const key of ['appId', 'mchId', 'currency']) assert.equal(doc[key], payment[key]);
  }
  assert.equal(refund.outTradeNo, payment.outTradeNo);
  assert.equal(refund.outRefundNo, payment.refundId);
  assert.equal(refund.outRefundNo, settlement.refundId);
  assert.equal(refund.refundId, 'SYNTHETIC_WECHAT_REFUND_01');
  assert.equal(refund.status, 'success');
  assert.equal(payment.status, 'success');
  assert.equal(payment.refundStatus, 'success');
  assert.equal(refund.totalFen, payment.amountFen);
  assert.equal(settlement.refundAmountFen, refund.amountFen);
  assert.equal(settlement.payerDepositAmountFen, payment.payerAmountFen);
  const netFen = payment.payerAmountFen - refund.amountFen;
  const amounts = { faceFen: payment.amountFen, paidFen: payment.payerAmountFen, refundedFen: refund.amountFen, netFen };
  assert(Object.values(amounts).every(amount => Number.isSafeInteger(amount) && amount >= 0));
  assert.equal(netFen, settlement.effectiveAmountCents);
  assert.equal(netFen, trip.effectiveAmountCents);
  return {
    recordCount: records.length,
    collectionCounts: Object.fromEntries([...byCollection.keys()].map(k => [k, 1])),
    ...amounts,
    currency: payment.currency,
    originalIdentifiersKept: true,
    relationshipsMatched: true
  };
}

async function verifyBatch(store, records = buildFixture()) {
  assert.deepEqual(records, buildFixture(), 'only the exact synthetic fixture may be verified');
  const readBack = [];
  for (const rec of records) {
    const stored = await store.read(rec._id);
    if (!stored) throw new Error(`synthetic record missing: ${rec.sourceCollection}/${rec._id}`);
    assertSame(stored, rec);
    readBack.push(stored);
  }
  return reconcile(readBack);
}

async function runRehearsal(store, records = buildFixture()) {
  const initial = await importBatch(store, records);
  const afterFirst = await verifyBatch(store, records);
  const rerun = await importBatch(store, records);
  const afterRerun = await verifyBatch(store, records);
  assert.deepEqual(rerun, { inserted: 0, unchanged: records.length });
  assert.deepEqual(afterRerun, afterFirst);
  return { initial, rerun, evidence: afterRerun };
}

function createSdkStore({ db, environmentId, sdk = 'node' }) {
  assert.equal(environmentId, TARGET_ENV, 'synthetic rehearsal can only use the designated new environment');
  assert(['node', 'wx'].includes(sdk), 'SDK family must be node or wx');
  if (sdk === 'node' || db?.config?.envName != null || db?.config?.env != null) {
    assert.equal(db?.config?.envName ?? db?.config?.env, TARGET_ENV, 'database instance is not bound to the designated environment');
    if (db.config.env != null) assert.equal(db.config.env, TARGET_ENV, 'database instance has conflicting environment bindings');
  } else {
    assert(
      [process.env.TCB_ENV, process.env.SCF_NAMESPACE, process.env.TENCENTCLOUD_RUNENV].filter(Boolean).includes(TARGET_ENV),
      'wx database runtime environment could not be confirmed'
    );
  }
  const collection = db.collection(TARGET_COLLECTION);
  const fixture = new Map(buildFixture().map(row => [row._id, row]));
  function checked(result) {
    if (result?.code && result.code !== '0') {
      const error = new Error(result.message ?? result.errMsg ?? 'Document SDK operation failed');
      error.code = result.code;
      throw error;
    }
    return result;
  }
  function missingDocument(error) {
    if ([error.code, error.errCode].includes('DATABASE_DOCUMENT_NOT_EXIST')) return true;
    return /document with _id .* does not exist/i.test([error.errMsg, error.message].join(' '));
  }
  return {
    async read(id) {
      assert(fixture.has(id), 'cannot read outside the synthetic fixture');
      try {
        const { data } = checked(await collection.doc(id).get());
        assert(data === null || Array.isArray(data) || typeof data === 'object', 'unexpected Document SDK read response');
        return Array.isArray(data) ? data[0] ?? null : data ?? null;
      } catch (error) {
        if (missingDocument(error)) return null;
        throw error;
      }
    },
    async insert(doc) {
      const expected = fixture.get(doc._id);
      assert.deepEqual(doc, expected, 'cannot write outside the synthetic fixture');
      const result = checked(await (sdk === 'wx' ? collection.add({ data: doc }) : collection.doc(doc._id).create(doc)));
      assert.equal(encodeExtended(result.id ?? result._id), expected._id, 'Document SDK did not return the requested synthetic key');
    }
  };
}

function makeMemoryStore() {
  const rows = new Map();
  return {
    async read(id) { return rows.has(id) ? structuredClone(rows.get(id)) : null; },
    async insert(doc) {
      if (rows.has(doc._id)) throw new Error('DuplicateKey');
      rows.set(doc._id, structuredClone(doc));
    },
    rows
  };
}

async function offline() {
  const fixture = parseFixture(readFileSync(fixturePath, 'utf8'));
  const store = makeMemoryStore();
  const result = await runRehearsal(store, fixture);
  assert.deepEqual(result.initial, { inserted: 8, unchanged: 0 });
  assert.equal(store.rows.size, 8);

  const interrupted = makeMemoryStore();
  let attempts = 0;
  await assert.rejects(importBatch({
    read: interrupted.read,
    async insert(doc) {
      if (++attempts === 3) throw new Error('synthetic interruption');
      await interrupted.insert(doc);
    }
  }, fixture), /synthetic interruption/);
  assert.equal(interrupted.rows.size, 2);
  assert.deepEqual(await importBatch(interrupted, fixture), { inserted: 6, unchanged: 2 });
  assert.deepEqual(await verifyBatch(interrupted, fixture), result.evidence);

  const conflict = makeMemoryStore();
  const different = structuredClone(fixture[4]);
  different.document.refundAmountFen++;
  await conflict.insert(different);
  await assert.rejects(importBatch(conflict, fixture), { code: 'SYNTHETIC_KEY_CONFLICT' });
  assert.equal(conflict.rows.size, 1);
  assert.deepEqual(await conflict.read(different._id), different);

  const raced = makeMemoryStore();
  let simulatedResponseLoss = true;
  const racedResult = await importBatch({
    read: raced.read,
    async insert(doc) {
      await raced.insert(doc);
      if (simulatedResponseLoss) {
        simulatedResponseLoss = false;
        throw new Error('synthetic lost write acknowledgement');
      }
    }
  }, fixture);
  assert.deepEqual(racedResult, { inserted: 7, unchanged: 1 });
  assert.deepEqual(await verifyBatch(raced, fixture), result.evidence);

  assert.throws(() => createSdkStore({ db: {}, environmentId: 'a-different-environment' }), /designated new environment/);
  assert.throws(() => createSdkStore({ db: { config: { envName: 'wrong' } }, environmentId: TARGET_ENV }), /not bound/);
  assert.throws(() => createSdkStore({ db: {}, environmentId: TARGET_ENV, sdk: 'wx' }), /could not be confirmed/);
  const denied = createSdkStore({ db: {
    config: { envName: TARGET_ENV },
    collection() { return { doc() { return { async get() { return { code: 'PERMISSION_DENIED' }; } }; } }; }
  }, environmentId: TARGET_ENV });
  await assert.rejects(importBatch(denied, fixture), { code: 'PERMISSION_DENIED' });
  return { ...result, resumedAfterInterruption: true, conflictPreserved: true, recoveredLostAcknowledgement: true, targetGuardVerified: true, readDenialStopsImport: true, localOnly: true };
}

module.exports = { TARGET_ENV, TARGET_COLLECTION, buildFixture, parseFixture, importBatch, verifyBatch, runRehearsal, createSdkStore };

if (require.main === module) {
  const [operation = 'check', output, ...extra] = process.argv.slice(2);
  if (operation === 'export' && output && !extra.length) {
    writeFileSync(output, JSON.stringify(encodeExtended(buildFixture()), null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    console.log(output);
  } else if (operation === 'check' && !output) {
    offline().then(result => console.log(JSON.stringify(result, null, 2)), error => {
      console.error(error.message);
      process.exitCode = 1;
    });
  } else {
    console.error('usage: node rehearsal.cjs [check | export <fixture.ejson>]');
    process.exitCode = 2;
  }
}
