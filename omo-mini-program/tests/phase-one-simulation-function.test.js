const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { runPhaseOneSimulation } = require('../../deploy/cloudbase/phase-one-simulation/simulation');

const NOW = Date.parse('2026-12-08T03:00:00.000Z');
const context = { APPID: 'wx5a2a75a6b09155e7', ENV: 'omo-new-staging-d8fzvpuu8a129872', OPENID: 'fixture_approved_user' };
const token = 'session_' + 'a'.repeat(64);
const vehicleId = 'OMO_SIM_PHASE1_0001';
const scenicId = 'oumo-phase1-simulation';
const hash = value => createHash('sha256').update(value).digest('hex');
const userId = hash(JSON.stringify([context.APPID, context.OPENID])).slice(0, 24);

function fixture() {
  const tables = Object.fromEntries(['User', 'Session', 'trips', 'trip_runtime', 'vehicles', 'scenic_areas',
    'payment_orders', 'payment_refunds', 'trip_settlements', 'historical_orders'].map(name => [name, new Map()]));
  tables.User.set(userId, { openid: context.OPENID, appId: context.APPID, status: 'active' });
  tables.Session.set(userId, { userId, openid: context.OPENID, appId: context.APPID,
    authSource: 'wechat_phone', tokenHash: hash(token), expireTime: new Date(NOW + 1000) });
  const env = { OMO_PHASE1_TESTER_ID: userId, OMO_PHASE1_SIMULATION_BATCH_ID: 'accepted-batch',
    OMO_PHASE1_SIMULATION_CREATE_ENABLED: 'true' };

  let lock = Promise.resolve();
  let writeFailure;
  let staleUpdate;
  let lostResponse = false;
  const db = { runTransaction(operation) {
    const transaction = lock.then(async () => {
      const copy = structuredClone(tables);
      const tx = { collection(name) {
        const rows = copy[name];
        return {
          doc(id) { return {
            async get() {
              if (!rows.has(id)) throw Object.assign(new Error('document not found'), { code: 'DATABASE_DOCUMENT_NOT_EXIST' });
              return { data: [structuredClone(rows.get(id))] };
            },
            async update({ data }) {
              if (staleUpdate === name) {
                staleUpdate = undefined;
                return { stats: { updated: 0 } };
              }
              assert(rows.has(id));
              rows.set(id, { ...rows.get(id), ...data });
              return { stats: { updated: 1 } };
            },
          }; },
          async add({ data }) {
            assert.equal(typeof data._id, 'string');
            assert(!rows.has(data._id), 'duplicate document identifier');
            if (writeFailure === name) {
              writeFailure = undefined;
              throw new Error('simulated sensitive upstream detail');
            }
            rows.set(data._id, structuredClone(data));
            return { _id: data._id };
          },
        };
      } };
      const result = await operation(tx);
      Object.assign(tables, copy);
      if (lostResponse) {
        lostResponse = false;
        throw new Error('simulated response lost after commit');
      }
      return result;
    });
    lock = transaction.catch(() => {});
    return transaction;
  } };

  const request = (action, extras = {}, overrides = {}) => runPhaseOneSimulation({
    db, context, env, event: { action, token, ...extras }, clock: () => NOW, ...overrides,
  });
  return { request, tables, env, failUpload: name => { writeFailure = name; },
    failUpdate: name => { staleUpdate = name; }, loseResponse: () => { lostResponse = true; } };
}

test('invalid native context or phone session is rejected before the create switch', async () => {
  const { request, tables, env } = fixture();
  delete env.OMO_PHASE1_SIMULATION_CREATE_ENABLED;
  const baseline = structuredClone(tables);
  for (const field of ['APPID', 'ENV', 'OPENID']) {
    assert.equal((await request('create', {}, { context: { ...context, [field]: 'other_context' } })).code, 401);
  }
  assert.equal((await request('read', { userInfo: { openId: context.OPENID, appId: context.APPID } }, { context: {} })).code, 401);
  assert.deepEqual(await request('read', { userInfo: { openId: 'other_user' } }), { code: 0, data: null });
  for (const invalid of [undefined, '', token.toUpperCase(), 'session_' + 'b'.repeat(64)]) {
    assert.equal((await request('create', { token: invalid })).code, 401);
  }
  assert.equal((await request('create', {}, { clock: () => NOW + 1000 })).code, 401);
  const session = tables.Session.get(userId);
  for (const [field, value] of Object.entries({ userId: 'other', appId: 'other', authSource: 'sms', openid: 'other' })) {
    tables.Session.set(userId, { ...session, [field]: value });
    assert.equal((await request('read')).code, 401);
  }
  tables.Session.set(userId, session);
  const user = tables.User.get(userId);
  tables.User.set(userId, { ...user, status: 'banned' });
  assert.equal((await request('cancel')).code, 401);
  tables.User.set(userId, user);
  assert.deepEqual(tables, baseline);
});

test('an authorized account is further restricted by a single tester ID, a fixed batch and explicit actions', async () => {
  const { request, env, tables } = fixture();
  const baseline = structuredClone(tables);
  env.OMO_PHASE1_TESTER_ID = `${userId},other`;
  assert.equal((await request('read')).code, 403);
  env.OMO_PHASE1_TESTER_ID = userId;
  for (const action of ['start', 'refund', 'sendCommand', '__proto__', null]) {
    assert.equal((await request(action)).code, 400);
  }
  for (const field of ['tripId', 'openid', 'ugvID', 'scenicAreaId', 'latitude', 'payment']) {
    assert.equal((await request('create', { [field]: 'fixture_untrusted' })).code, 400);
  }
  delete env.OMO_PHASE1_SIMULATION_BATCH_ID;
  assert.equal((await request('read')).code, 503);
  env.OMO_PHASE1_SIMULATION_BATCH_ID = 'accepted-batch';
  delete env.OMO_PHASE1_SIMULATION_CREATE_ENABLED;
  assert.equal((await request('create')).code, 403);
  assert.deepEqual(await request('read'), { code: 0, data: null });
  assert.equal((await request('cancel')).code, 404);
  assert.deepEqual(tables, baseline);
});

test('concurrent create calls and retries reuse one traceable order, then cancellation works with create disabled', async () => {
  const { request, tables, env } = fixture();
  const oldVehicle = { _id: 'archived-vehicle', status: 'available', activeOrderId: null };
  tables.vehicles.set(oldVehicle._id, oldVehicle);
  const [created, repeated] = await Promise.all([request('create'), request('create')]);
  assert.equal(created.code, 0);
  assert.deepEqual(repeated, created);
  assert.deepEqual(Object.keys(created.data).sort(), ['orderId', 'orderNo', 'status', 'vehicleId']);
  assert.match(created.data.orderNo, /^OM\d{16}$/);
  assert.equal(created.data.status, 'waiting_pickup');
  const verified = tables.trips.get(created.data.orderId);
  assert.equal(tables.trips.size, 1);
  assert.deepEqual([verified.orderNo, verified.scenicAreaId, verified.ugvID, verified.isDemo, verified.simulation],
    [created.data.orderNo, scenicId, vehicleId, true, true]);
  assert.equal(verified.originalAmountCents, 0);
  assert.equal(tables.trip_runtime.size, 1);
  assert.equal(tables.trip_runtime.get(verified.runtimeId).tripId, verified._id);
  assert.equal(tables.scenic_areas.get(scenicId).isDemo, true);
  assert.equal(tables.vehicles.get(vehicleId).activeOrderId, verified._id);
  assert.deepEqual(await request('read'), created);

  env.OMO_PHASE1_SIMULATION_CREATE_ENABLED = 'false';
  assert.equal((await request('create')).code, 403);
  const cancelled = { code: 0, data: { ...created.data, status: 'cancelled' } };
  const cancels = await Promise.all([request('cancel'), request('cancel')]);
  assert.deepEqual(cancels, [cancelled, cancelled]);
  assert.deepEqual(await request('read'), cancelled);
  const released = tables.vehicles.get(vehicleId);
  assert.deepEqual([released.status, released.activeOrderId], ['available', null]);
  assert.deepEqual(tables.vehicles.get(oldVehicle._id), oldVehicle);
  env.OMO_PHASE1_SIMULATION_CREATE_ENABLED = 'true';
  assert.equal((await request('create')).code, 409);
  assert.equal(tables.trips.size, 1);
  assert.equal(tables.trip_runtime.size, 1);
  for (const name of ['payment_orders', 'payment_refunds', 'trip_settlements', 'historical_orders']) {
    assert.equal(tables[name].size, 0);
  }
});

test('ID and linkage collisions stop creation or cancellation without overwriting records', async () => {
  const original = fixture();
  const { data } = await original.request('create');
  const trip = original.tables.trips.get(data.orderId);
  const runtime = original.tables.trip_runtime.get(trip.runtimeId);
  const vehicle = original.tables.vehicles.get(vehicleId);
  for (const [name, row] of [
    ['trips', { ...trip, openid: 'different_owner' }],
    ['trip_runtime', { ...runtime, tripId: 'different_trip' }],
    ['vehicles', { ...vehicle, simulation: false, status: 'available', activeOrderId: null }],
    ['scenic_areas', { _id: scenicId, isDemo: false }],
  ]) {
    const { request, tables } = fixture();
    tables[name].set(row._id, row);
    const baseline = structuredClone(tables);
    assert.equal((await request('create')).code, 409);
    assert.deepEqual(tables, baseline);
  }
  original.tables.vehicles.set(vehicleId, { ...vehicle, activeOrderId: 'different_trip' });
  const baseline = structuredClone(original.tables);
  assert.equal((await original.request('cancel')).code, 409);
  assert.deepEqual(original.tables, baseline);
});

test('transaction failure leaves no partial records and uncertain commits are resolved by a read or retry', async () => {
  const { request, tables, failUpload, failUpdate, loseResponse } = fixture();
  const baseline = structuredClone(tables);
  failUpload('trip_runtime');
  const failed = await request('create');
  assert.equal(failed.code, 503);
  assert.doesNotMatch(failed.msg, /upstream/);
  assert.deepEqual(tables, baseline);

  loseResponse();
  assert.equal((await request('create')).code, 503);
  const current = await request('read');
  assert.equal(current.code, 0);
  assert.deepEqual(await request('create'), current);

  const beforeCancel = structuredClone(tables);
  failUpdate('vehicles');
  assert.equal((await request('cancel')).code, 503);
  assert.deepEqual(tables, beforeCancel);
  assert.equal((await request('cancel')).data.status, 'cancelled');
});
