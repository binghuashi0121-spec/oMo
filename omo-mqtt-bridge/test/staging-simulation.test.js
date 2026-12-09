const test = require('node:test');
const assert = require('node:assert/strict');
const { registerStagingSimulation, simulationEnabled, SIM_ID, PHASE_ONE_SIM_ID, STAGING_ENV } = require('../stagingSimulation');
const { registerTripGatewayRoutes } = require('../tripGateway');
const { convertGcj02ToWgs84, convertWgs84ToGcj02 } = require('../../omo-mini-program/utils/vehicleControl');
const { createHash } = require('node:crypto');

function fixture(sdkStyle = false, env = { TCB_ENV: STAGING_ENV }) {
  if (sdkStyle) require('../node_modules/@cloudbase/database/dist/commonjs');
  const collectionTransaction = sdkStyle && typeof require('../node_modules/@cloudbase/database/dist/commonjs/transaction')
    .Transaction.prototype.collection === 'function';
  const tables = { scenic_areas: {}, vehicles: {}, trips: {}, trip_runtime: {}, trip_settlements: {}, financial_adjustments: {}, User: {}, Session: {} };
  let serial = 0;
  let failCommit = false;
  function update(row, values) {
    for (const [key, value] of Object.entries(values)) {
      if (value?.operator === 'inc') row[key] = (row[key] || 0) + value.value;
      else if (value?.operator === 'push') row[key] = [...(row[key] || []), value.value];
      else if (value?.operator === 'set') row[key] = structuredClone(value.value);
      else {
        const parts = key.split('.');
        let target = row;
        for (const part of parts.slice(0, -1)) {
          if (target[part] === null) throw new Error('Cannot create field in null parent: ' + key);
          target = target[part] ??= {};
        }
        target[parts.at(-1)] = structuredClone(value);
      }
    }
  }
  const db = {
    command: { in: value => ({ operator: 'in', value }), inc: value => ({ operator: 'inc', value }), push: value => ({ operator: 'push', value }),
      set: sdkStyle ? require('../node_modules/@cloudbase/database/dist/commonjs/command').Command.set : value => ({ operator: 'set', value }) },
    serverDate: () => new Date(Date.now()),
    collection(name) {
      function query(filter = {}) {
        return { limit() { return this; }, async get() { return { data: Object.values(tables[name]).filter(row => Object.entries(filter).every(([key, value]) => value?.operator === 'in' ? value.value.includes(row[key]) : row[key] === value)).map(row => structuredClone(row)) }; } };
      }
      return {
        ...query(), where: query,
        doc(id) { return { _coll: name, id,
          async get() { const row = structuredClone(tables[name][id] || null); return { data: sdkStyle ? (row ? [row] : []) : row }; },
          async set(values) { tables[name][id] = { ...structuredClone(values), _id: id }; },
          async update(values) { assert.ok(tables[name][id]); update(tables[name][id], values); }
        }; },
        async add(values) { const id = `record-${++serial}`; tables[name][id] = { ...structuredClone(values), _id: id }; return { id, _id: id }; }
      };
    },
    async executeTransaction(fn) {
      if (!sdkStyle) return fn(db);
      if (sdkStyle === 'current' || collectionTransaction) {
        const { Db } = require('../node_modules/@cloudbase/database/dist/commonjs');
        const { EJSON } = require('../node_modules/bson');
        const previous = Db.reqClass;
        Db.reqClass = class {
          async send(action, params = {}) {
            if (action === 'database.startTransaction') return { transactionId: 'current-sdk-test' };
            if (action === 'database.commitTransaction' || action === 'database.abortTransaction') return {};
            const table = tables[params.collectionName];
            if (action === 'database.insertDocument') {
              const ids = params.data.map(encoded => {
                const row = EJSON.parse(encoded); const id = row._id || `record-${++serial}`;
                table[id] = { ...row, _id: id }; return id;
              });
              return { data: { insertedIds: ids } };
            }
            const id = EJSON.parse(params.query)._id;
            if (action === 'database.getDocument') return { data: { list: table[id] ? [EJSON.stringify(table[id])] : [] } };
            if (action === 'database.modifyDocument') {
              const values = EJSON.parse(params.data);
              if (!params.merge) table[id] = { ...values, _id: id };
              else update(table[id], values.$set);
              return { data: { updated: 1, upsert_id: id } };
            }
            throw new Error('Unexpected current SDK operation: ' + action);
          }
        };
        try { return await new Db({ throwOnCode: true }).runTransaction(fn); }
        finally { Db.reqClass = previous; }
      }
      const { Transaction } = require('../node_modules/@cloudbase/database/dist/commonjs/transaction');
      const { EJSON } = require('../node_modules/bson');
      const { Db } = require('../node_modules/@cloudbase/database/dist/commonjs');
      const previousRequestClass = Db.reqClass;
      Db.reqClass = class LocalTransport {};
      let transaction;
      try { transaction = new Transaction({ config: {} }); } finally { Db.reqClass = previousRequestClass; }
      transaction._request.send = async (action, params) => {
        if (action === 'database.startTransaction') return { transactionId: 'local-test-transaction' };
        if (action === 'database.commitTransaction' || action === 'database.abortTransaction') return {};
        const table = tables[params.collectionName];
        if (action === 'database.getInTransaction') return { data: EJSON.stringify(table[params._id] || null), requestId: 'local' };
        if (action === 'database.updateDocInTransaction') {
          const values = EJSON.parse(params.data);
          if (params.upsert) table[params._id] = { ...values, _id: params._id };
          else update(table[params._id], values.$set);
          return { updated: EJSON.stringify(1), requestId: 'local' };
        }
        throw new Error('Unexpected transaction operation: ' + action);
      };
      await transaction.init();
      await fn(transaction);
      await transaction.commit();
      // Actual Node SDK runTransaction returns void, not callback's result.
    }
  };
  // Serializable, rollback-capable local transport; production conflict retries are SDK-owned.
  let transactionTail = Promise.resolve();
  db.runTransaction = async fn => {
    const prior = transactionTail;
    let release;
    transactionTail = new Promise(resolve => { release = resolve; });
    await prior;
    const before = structuredClone(tables);
    try {
      const value = await db.executeTransaction(fn);
      if (failCommit) { failCommit = false; throw new Error('injected commit failure'); }
      return value;
    } catch (error) {
      for (const key of Object.keys(tables)) tables[key] = before[key];
      throw error;
    } finally { release(); }
  };
  let middleware;
  const routes = {};
  const app = { use(fn) { middleware = fn; }, get(path, fn) { routes[`GET ${path}`] = fn; }, post(path, fn) { routes[`POST ${path}`] = fn; } };
  registerStagingSimulation(app, { db, toWgs84: convertGcj02ToWgs84, toGcj02: convertWgs84ToGcj02, env });
  registerTripGatewayRoutes(app, { db, withTimeout: promise => promise, dbQueryTimeoutMs: 1000, isMqttConnected: () => false });
  async function request(method, path, data = {}, user = 'test_user_123', extraHeaders = {}) {
    const req = { method, path, body: method === 'POST' ? data : {}, query: method === 'GET' ? data : {}, requestId: 'local-simulation-test', headers: user ? { 'x-wx-env': env.TCB_ENV, 'x-wx-appid': env.WECHAT_APP_ID || '', 'x-wx-source': 'wx_client', 'x-wx-openid': user, ...extraHeaders } : {} };
    let result;
    const res = { status(code) { this.statusCode = code; return this; }, json(body) { result = body; return this; } };
    await middleware(req, res, async () => { const route = routes[`${method} ${path}`]; if (route) await route(req, res); else result = { realRouteReached: true }; });
    return result;
  }
  return { tables, request, failNextCommit() { failCommit = true; } };
}

test('simulation is restricted to the exact staging environment and has a kill switch', () => {
  assert.equal(simulationEnabled({ TCB_ENV: STAGING_ENV }), true);
  assert.equal(simulationEnabled({ TCB_ENV: STAGING_ENV, STAGING_SIMULATION_ENABLED: 'false' }), false);
  for (const env of ['omo-mqtt-prod-2g4zisao87d6ec54', 'other-staging', '']) assert.equal(simulationEnabled({ TCB_ENV: env }), false);
});

test('company test stage creates an identifiable order only for an approved phone session and blocks funds and real vehicle commands', async () => {
  const openid = 'test_user_123';
  const appId = 'wx5a2a75a6b09155e7';
  const hash = input => createHash('sha256').update(input).digest('hex');
  const id = hash(JSON.stringify([appId, openid])).slice(0, 24);
  const token = 'session_' + 'a'.repeat(64);
  const env = { TCB_ENV: 'omo-new-staging-d8fzvpuu8a129872', WECHAT_APP_ID: appId,
    OMO_PHASE1_SIMULATION_ENABLED: 'true', OMO_PHASE1_TESTER_IDS: id };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  try {
    const { tables, request } = fixture(false, env);
    const location = { latitude: 28.18, longitude: 112.94 };
    const run = (method, path, data = {}) => request(method, path, data, openid, { 'x-omo-phase1-session': token });
    assert.equal((await request('POST', '/simulation/prepare', location)).code, 'SIMULATION_TESTER_REQUIRED');
    assert.equal((await run('POST', '/payment/deposit/create')).code, 'SIMULATION_ONLY');
    assert.equal((await run('POST', '/sendCommand', { ugvID: 'REAL_CAR' })).code, 'SIMULATION_ONLY');
    assert.equal((await run('POST', '/trip/unlock', { ugvID: 'REAL_CAR' })).code, 'SIMULATION_ONLY');
    const migratedVehicle = { _id: SIM_ID, ugvID: SIM_ID, scenicAreaId: 'original-site', simulation: true,
      status: 'available', lastReportAt: Date.now(), lat: 28.18, lng: 112.94 };
    tables.vehicles[SIM_ID] = structuredClone(migratedVehicle);
    tables.User[id] = { appId, openid, status: 'active' };
    tables.Session[id] = { userId: id, appId, openid, authSource: 'wechat_phone', tokenHash: hash(token), expireTime: new Date(Date.now() + 60_000) };
    assert.equal((await run('POST', '/simulation/prepare', location)).data.ugvID, PHASE_ONE_SIM_ID);
    assert.deepEqual((await request('GET', '/vehicles/available')).data, []);
    assert.deepEqual((await run('GET', '/vehicles/available')).data.map(vehicle => vehicle.ugvID), [PHASE_ONE_SIM_ID]);
    assert.equal((await run('POST', '/trip/unlock', { ugvID: SIM_ID })).code, 'SIMULATION_ONLY');
    const created = await run('POST', '/trip/unlock', { ugvID: PHASE_ONE_SIM_ID });
    assert.equal(created.code, 0);
    const saved = tables.trips[created.data.tripId];
    const loaded = await run('GET', '/trip/active');
    assert.equal(loaded.data.orderNo, saved.orderNo);
    assert.equal(loaded.data.status, 'waiting_pickup');
    assert.equal(saved.scenicAreaId, 'oumo-phase1-simulation');
    assert.equal(saved.simulation, true);
    assert.equal(saved.isDemo, true);
    assert.equal((await run('POST', '/trip/cancel', { tripId: created.data.tripId })).code, 0);
    assert.equal(tables.vehicles[PHASE_ONE_SIM_ID].activeOrderId, null);
    assert.deepEqual(tables.vehicles[SIM_ID], migratedVehicle);
    env.OMO_PHASE1_SIMULATION_ENABLED = 'false';
    assert.equal((await run('POST', '/payment/deposit/create')).code, 'SIMULATION_ONLY');
    assert.equal((await run('POST', '/trip/unlock', { ugvID: PHASE_ONE_SIM_ID })).code, 'SIMULATION_DISABLED');
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

for (const sdkStyle of [false, true, 'current']) {
test(`real handlers (${sdkStyle ? 'actual Node SDK Transaction class' : 'collection adapter'}): full simulation without MQTT`, async () => {
  const prior = process.env.TCB_ENV;
  const realNow = Date.now;
  process.env.TCB_ENV = STAGING_ENV;
  let now = realNow();
  Date.now = () => now;
  try {
    const { request, tables } = fixture(sdkStyle);
    assert.equal((await request('POST', '/simulation/prepare', { latitude: 28.18, longitude: 112.94 }, null)).code, 'BRIDGE_AUTH_UNTRUSTED_IDENTITY');
    assert.equal((await request('POST', '/simulation/prepare', { latitude: 28.18, longitude: 112.94 })).code, 0);
    assert.equal((await request('GET', '/vehicles/available')).data[0].ugvID, SIM_ID);
    const unlocked = await request('POST', '/trip/unlock', { ugvID: SIM_ID });
    assert.equal(unlocked.code, 0, JSON.stringify(unlocked));
    const { tripId, runtimeId } = unlocked.data;
    assert.equal(tables.trips[tripId].scenicAreaId, 'staging-test-site');
    assert.equal(tables.vehicles[SIM_ID].scenicAreaId, 'staging-test-site');
    assert.equal(tables.scenic_areas['staging-test-site'].name, '测试场地');
    assert.deepEqual(tables.scenic_areas['staging-test-site'].routeGeoJson.features, []);
    assert.equal(tables.trips[tripId].simulation, true);
    assert.equal((await request('GET', '/vehicles/available')).data.length, 0, 'busy simulator must not be selectable');
    assert.equal((await request('POST', '/simulation/prepare', { latitude: 28.18, longitude: 112.94 })).code, 'SIMULATION_UNAVAILABLE');
    const command = (messageType, data) => request('POST', '/sendCommand', { ugvID: SIM_ID, messageType, command: { ugvID: SIM_ID, ...data } });
    assert.equal((await request('POST', '/sendCommand', { ugvID: SIM_ID, messageType: 'ugvSetMode', command: { ugvID: SIM_ID, mode: 2, speedMode: 2 } }, 'another_user_123')).code, 'SIMULATION_UNAVAILABLE');
    assert.equal((await command('ugvSetMode', { mode: 2, speedMode: 2 })).code, 0);
    const pickup = convertGcj02ToWgs84(28.18, 112.94);
    assert.equal((await command('autoDriving', { opt_mode: 1, latitude: pickup.latitude, longitude: pickup.longitude, upload: 0 })).code, 0);
    const planned = await request('GET', '/vehicleStatus', { ugvID: SIM_ID });
    assert.ok(planned.data.latestResponse.payload.total_distance > 0);
    assert.equal(planned.data.latestResponse.payload.requestMessageNo.length > 0, true);
    assert.equal((await command('autoDriving', { opt_mode: 2, max_speed: 2 })).code, 0);
    for (let i = 0; i < 20; i++) { now += 1000; await request('GET', '/vehicleStatus', { ugvID: SIM_ID }); }
    assert.equal(tables.vehicles[SIM_ID].statusInfo.autoStatus, 6);
    assert.equal((await request('POST', '/trip/start', { tripId })).code, 0);
    const startedAt = tables.trips[tripId].startTime;
    now += 1000;
    assert.equal((await request('POST', '/trip/start', { tripId })).code, 0);
    assert.deepEqual(tables.trips[tripId].startTime, startedAt);
    assert.equal((await command('ugvSetMode', { mode: 1, speedMode: 2 })).code, 0);
    assert.equal((await command('ugvSetMove', { speed: 1, angle: 0 })).code, 0);
    const before = tables.vehicles[SIM_ID].lat;
    now += 1000;
    assert.equal((await request('GET', '/vehicleStatus', { ugvID: SIM_ID })).code, 0);
    assert.ok(tables.vehicles[SIM_ID].lat > before);
    assert.equal((await command('ugvSetMove', { speed: 0, angle: 0 })).code, 0);
    assert.equal((await request('POST', '/trip/runtime', { runtimeId, distanceIncrement: 10, parkingAction: 'start' })).code, 0);
    assert.equal((await request('POST', '/trip/runtime', { runtimeId, distanceIncrement: 10 }, 'another_user_123')).code, 1003, 'Node SDK array reads must still enforce runtime ownership');
    const increment = { runtimeId, distanceIncrement: 3, operationId: 'runtime_retry_001' };
    assert.equal((await request('POST', '/trip/runtime', increment)).code, 0);
    assert.equal((await request('POST', '/trip/runtime', increment)).data.duplicate, true);
    assert.equal(tables.trip_runtime[runtimeId].distanceMetersRaw, 13);
    assert.equal((await request('POST', '/trip/runtime', { ...increment, distanceIncrement: 4 })).code, 'RUNTIME_CONFLICT');
    assert.equal((await request('POST', '/trip/runtime', { runtimeId, parkingAction: 'start' })).code, 0);
    assert.equal(tables.trip_runtime[runtimeId].parkingSessions.length, 1);
    assert.notEqual((await command('ugvSetMode', { mode: 1, speedMode: 1 })).code, 0);
    now += 6 * 60000;
    assert.equal((await request('POST', '/trip/runtime', { runtimeId, parkingAction: 'end' })).code, 0);
    assert.ok(tables.trip_runtime[runtimeId].parkingSessions[0].endAt, 'parking end must persist when Node SDK returns a document array');
    const ended = await request('POST', '/trip/end', { tripId });
    assert.equal(ended.code, 0, JSON.stringify(ended));
    assert.equal(tables.trips[tripId].status, 'completed');
    const repeatedEnd = await request('POST', '/trip/end', { tripId });
    assert.equal(repeatedEnd.code, 0);
    assert.equal(repeatedEnd.data.settleId, ended.data.settleId);
    assert.equal(Object.keys(tables.trip_settlements).length, 1);
    assert.equal((await request('POST', '/trip/runtime', increment)).data.duplicate, true);
    assert.equal((await request('POST', '/trip/runtime', { runtimeId, distanceIncrement: 10, operationId: 'after_end_01' })).code, 'RUNTIME_CONFLICT');
    const original = tables.trip_settlements[ended.data.settleId].originalAmountCents;
    tables.financial_adjustments.credit = { settlementId: ended.data.settleId, amountCents: -100, reason: 'private admin reason' };
    const detail = (await request('GET', '/trip/detail', { tripId })).data;
    assert.deepEqual(detail.billing, { originalAmountCents: original, adjustmentAmountCents: -100, effectiveAmountCents: original - 100 });
    assert.equal(JSON.stringify(detail).includes('private admin reason'), false);
    tables.financial_adjustments.reversal = { settlementId: ended.data.settleId, amountCents: 100 };
    assert.equal((await request('GET', '/trips/completed')).data[0].billing.effectiveAmountCents, original);
    assert.equal(tables.vehicles[SIM_ID].activeOrderId, null);
    assert.equal((await request('GET', '/trips/completed')).data.length, 1);
    assert.equal((await request('GET', '/trip/detail', { tripId })).data.runtime.distanceMetersRaw, 13);
    const second = await request('POST', '/trip/unlock', { ugvID: SIM_ID });
    assert.equal(second.code, 0);
    assert.equal((await request('POST', '/trip/cancel', { tripId: second.data.tripId })).code, 0);
    assert.equal((await request('POST', '/sendCommand', { ugvID: 'OMO_0008', messageType: 'ugvSetMode', command: { ugvID: 'OMO_0008' } })).realRouteReached, true, 'real vehicles are never intercepted');
  } finally {
    Date.now = realNow;
    if (prior === undefined) delete process.env.TCB_ENV; else process.env.TCB_ENV = prior;
  }
});

}

for (const sdkStyle of [false, 'current']) {
  test(`concurrent simulation claims, rollback and competing terminal actions (${sdkStyle})`, async () => {
    const prior = process.env.TCB_ENV;
    process.env.TCB_ENV = STAGING_ENV;
    try {
      const { request, tables, failNextCommit } = fixture(sdkStyle);
      failNextCommit();
      assert.notEqual((await request('POST', '/simulation/prepare', { latitude: 28.18, longitude: 112.94 })).code, 0);
      assert.equal(Object.keys(tables.vehicles).length, 0);
      assert.equal((await request('POST', '/simulation/prepare', { latitude: 28.18, longitude: 112.94 })).code, 0);
      const attempts = await Promise.all([
        request('POST', '/trip/unlock', { ugvID: SIM_ID }),
        request('POST', '/trip/unlock', { ugvID: SIM_ID }, 'second_user_123'),
        request('POST', '/trip/unlock', { ugvID: SIM_ID })
      ]);
      assert.equal(attempts.filter(item => item.code === 0).length, 1);
      assert.equal(Object.keys(tables.trips).length, 1);
      const trip = Object.values(tables.trips)[0];
      assert.equal((await request('GET', '/trip/detail', { tripId: trip._id }, 'outsider_123')).code, 1003);
      await Promise.all([
        request('POST', '/trip/start', { tripId: trip._id }, trip.openid),
        request('POST', '/trip/cancel', { tripId: trip._id }, trip.openid)
      ]);
      if (tables.trips[trip._id].status === 'active') {
        const ends = await Promise.all([1, 2].map(() => request('POST', '/trip/end', { tripId: trip._id }, trip.openid)));
        assert.ok(ends.every(item => item.code === 0));
        assert.equal(Object.keys(tables.trip_settlements).length, 1);
      } else {
        assert.equal(tables.trips[trip._id].status, 'cancelled');
        assert.equal(Object.keys(tables.trip_settlements).length, 0);
      }
      assert.equal(tables.vehicles[SIM_ID].activeOrderId, null);
    } finally {
      if (prior === undefined) delete process.env.TCB_ENV; else process.env.TCB_ENV = prior;
    }
  });
}
