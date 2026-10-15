const test = require('node:test');
const assert = require('node:assert/strict');
const { registerStagingSimulation, simulationEnabled, SIM_ID, STAGING_ENV } = require('../stagingSimulation');
const { registerTripGatewayRoutes } = require('../tripGateway');
const { convertGcj02ToWgs84, convertWgs84ToGcj02 } = require('../../omo-mini-program/utils/vehicleControl');

function fixture(sdkStyle = false) {
  const tables = { vehicles: {}, trips: {}, trip_runtime: {}, trip_settlements: {} };
  let serial = 0;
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
    async runTransaction(fn) {
      if (!sdkStyle) return fn(db);
      if (sdkStyle === 'current') {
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
  let middleware;
  const routes = {};
  const app = { use(fn) { middleware = fn; }, get(path, fn) { routes[`GET ${path}`] = fn; }, post(path, fn) { routes[`POST ${path}`] = fn; } };
  registerStagingSimulation(app, { db, toWgs84: convertGcj02ToWgs84, toGcj02: convertWgs84ToGcj02, env: { TCB_ENV: STAGING_ENV } });
  registerTripGatewayRoutes(app, { db, withTimeout: promise => promise, dbQueryTimeoutMs: 1000, isMqttConnected: () => false });
  async function request(method, path, data = {}, user = 'test_user_123') {
    const req = { method, path, body: method === 'POST' ? data : {}, query: method === 'GET' ? data : {}, requestId: 'local-simulation-test', headers: user ? { 'x-wx-env': STAGING_ENV, 'x-wx-source': 'wx_client', 'x-wx-openid': user } : {} };
    let result;
    const res = { status(code) { this.statusCode = code; return this; }, json(body) { result = body; return this; } };
    await middleware(req, res, async () => { const route = routes[`${method} ${path}`]; if (route) await route(req, res); else result = { realRouteReached: true }; });
    return result;
  }
  return { tables, request };
}

test('simulation is restricted to the exact staging environment and has a kill switch', () => {
  assert.equal(simulationEnabled({ TCB_ENV: STAGING_ENV }), true);
  assert.equal(simulationEnabled({ TCB_ENV: STAGING_ENV, STAGING_SIMULATION_ENABLED: 'false' }), false);
  for (const env of ['omo-mqtt-prod-2g4zisao87d6ec54', 'other-staging', '']) assert.equal(simulationEnabled({ TCB_ENV: env }), false);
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
    assert.equal((await command('ugvSetMode', { mode: 1, speedMode: 2 })).code, 0);
    assert.equal((await command('ugvSetMove', { speed: 1, angle: 0 })).code, 0);
    const before = tables.vehicles[SIM_ID].lat;
    now += 1000;
    assert.equal((await request('GET', '/vehicleStatus', { ugvID: SIM_ID })).code, 0);
    assert.ok(tables.vehicles[SIM_ID].lat > before);
    assert.equal((await command('ugvSetMove', { speed: 0, angle: 0 })).code, 0);
    assert.equal((await request('POST', '/trip/runtime', { runtimeId, distanceIncrement: 10, parkingAction: 'start' })).code, 0);
    assert.equal((await request('POST', '/trip/runtime', { runtimeId, distanceIncrement: 10 }, 'another_user_123')).code, 1003, 'Node SDK array reads must still enforce runtime ownership');
    now += 6 * 60000;
    assert.equal((await request('POST', '/trip/runtime', { runtimeId, parkingAction: 'end' })).code, 0);
    assert.ok(tables.trip_runtime[runtimeId].parkingSessions[0].endAt, 'parking end must persist when Node SDK returns a document array');
    const ended = await request('POST', '/trip/end', { tripId });
    assert.equal(ended.code, 0, JSON.stringify(ended));
    assert.equal(tables.trips[tripId].status, 'completed');
    assert.equal(tables.vehicles[SIM_ID].activeOrderId, null);
    assert.equal((await request('GET', '/trips/completed')).data.length, 1);
    assert.equal((await request('GET', '/trip/detail', { tripId })).data.runtime.distanceMetersRaw, 10);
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
