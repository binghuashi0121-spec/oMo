const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const root = path.resolve(__dirname, '../..');
const NOW = Date.parse('2026-10-06T06:00:00Z');
const MINUTE = 60000;
class FixedDate extends Date {
  constructor(...args) { super(...(args.length ? args : [NOW])); }
  static now() { return NOW; }
}

function loadModule(relative, dependencies = {}, globals = {}) {
  const filename = path.join(root, relative);
  const localRequire = createRequire(filename);
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module, exports: module.exports,
    require: (name) => Object.hasOwn(dependencies, name) ? dependencies[name] : localRequire(name),
    Date: FixedDate, console: { log() {}, warn() {}, error() {} },
    setInterval: () => 1, clearInterval() {}, ...globals
  }, { filename });
  return module.exports;
}

function database(fixture) {
  const state = {
    trips: { trip: { _id: 'trip', status: 'active', openid: 'test_user_123', vehicleId: 'vehicle', ugvID: 'TEST_LOCAL', runtimeId: 'runtime', startTime: NOW - fixture.duration } },
    trip_runtime: { runtime: { _id: 'runtime', distanceMetersRaw: fixture.distance ?? 1500, ...fixture.runtime } },
    vehicles: { vehicle: { _id: 'vehicle', ugvID: 'TEST_LOCAL', lat: 31, lng: 121, lastReportAt: NOW } },
    trip_settlements: {}
  };
  const db = {
    command: {}, serverDate: () => new Date(NOW),
    collection(name) {
      return {
        doc(id) {
          return {
            async get() { return { data: state[name][id] }; },
            async update(input) { Object.assign(state[name][id], input.data || input); }
          };
        },
        where(filter) {
          return { limit() { return { async get() { return { data: Object.values(state[name]).filter(row => Object.entries(filter).every(([key, value]) => row[key] === value)) }; } }; } };
        },
        async add(input) { state[name].settlement = input.data || input; return { _id: 'settlement' }; }
      };
    },
    async runTransaction(callback) { return callback(db); }
  };
  return { db, state };
}

async function settle(fixture, bridge) {
  const { db, state } = database(fixture);
  let result;
  if (bridge) {
    const identity = loadModule('omo-mqtt-bridge/cloudbaseIdentity.js', {}, { process: { env: { TCB_ENV: 'omo-test' } } });
    const gateway = loadModule('omo-mqtt-bridge/tripGateway.js', { './cloudbaseIdentity': identity });
    const routes = {};
    gateway.registerTripGatewayRoutes({ get() {}, post(route, handler) { routes[route] = handler; } }, {
      db, withTimeout: value => value, dbQueryTimeoutMs: 1000, isMqttConnected: () => true
    });
    const res = { status() { return this; }, json(body) { result = body; } };
    await routes['/mqtt/trip/end']({ body: { tripId: 'trip' }, requestId: 'local-pricing-test', headers: {
      'x-wx-openid': 'test_user_123', 'x-wx-env': 'omo-test', 'x-wx-source': 'wx_devtools'
    } }, res);
  } else {
    const cloud = { init() {}, database: () => db, getWXContext: () => ({ OPENID: 'test_user_123' }) };
    result = await loadModule('omo-mini-program/cloudfunctions/endTrip/index.js', { 'wx-server-sdk': cloud }).main({ tripId: 'trip' });
  }
  assert.equal(result.code, 0, JSON.stringify(result));
  assert.equal(state.trips.trip.status, 'completed');
  assert.equal(state.vehicles.vehicle.activeOrderId, null);
  return state.trip_settlements.settlement;
}

async function pageEstimate(fixture) {
  let definition;
  const { state } = database(fixture);
  const storage = {};
  loadModule('omo-mini-program/pages/jinhangzhong/jinhangzhong.js', {
    '../../utils/bridgeApi': { isBridgeSuccess: r => r.code === 0, callBridge: async () => ({ code: 0, data: { trip: state.trips.trip, runtime: state.trip_runtime.runtime } }) }
  }, {
    Page: value => { definition = value; },
    wx: { getStorageSync: key => storage[key], setStorageSync: (key, value) => { storage[key] = value; }, removeStorageSync: key => { delete storage[key]; } }
  });
  const page = { ...definition, data: { ...definition.data, tripId: 'trip' }, setData(value) { Object.assign(this.data, value); } };
  page.fetchTripRuntimeId();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.data.tripStartTime, NOW - fixture.duration);
  return page;
}

test('independently deployed pricing copies remain identical', () => {
  const canonical = fs.readFileSync(path.join(root, 'omo-mini-program/utils/tripPricing.js'), 'utf8');
  for (const copy of ['omo-mqtt-bridge/tripPricing.js', 'omo-mini-program/cloudfunctions/endTrip/tripPricing.js']) {
    assert.equal(fs.readFileSync(path.join(root, copy), 'utf8'), canonical, copy);
  }
});

const ended = duration => ({ startAt: NOW - duration - MINUTE, endAt: NOW - MINUTE });
const cases = [
  { name: 'no parking', duration: 20 * MINUTE, runtime: {}, parking: 0, total: 20 },
  { name: 'exactly five minutes is free', duration: 20 * MINUTE, runtime: { parkingSessions: [ended(5 * MINUTE)] }, parking: 0, total: 20 },
  { name: 'one millisecond past free period', duration: 20 * MINUTE, runtime: { parkingSessions: [ended(5 * MINUTE + 1)] }, parking: 8, total: 28 },
  { name: 'exactly ten minutes', duration: 20 * MINUTE, runtime: { parkingSessions: [ended(10 * MINUTE)] }, parking: 8, total: 28 },
  { name: 'one millisecond past ten minutes', duration: 20 * MINUTE, runtime: { parkingSessions: [ended(10 * MINUTE + 1)] }, parking: 16, total: 36 },
  { name: 'separate short sessions do not pool their free minutes', duration: 20 * MINUTE, runtime: { parkingSessions: [
    { startAt: NOW - 18 * MINUTE, endAt: NOW - 14 * MINUTE },
    { startAt: NOW - 8 * MINUTE, endAt: NOW - 4 * MINUTE }
  ] }, parking: 0, total: 20 },
  { name: 'each parking session gets its free period', duration: 20 * MINUTE, runtime: { parkingSessions: [
    { startAt: NOW - 18 * MINUTE, endAt: NOW - 12 * MINUTE },
    { startAt: NOW - 9 * MINUTE, endAt: NOW - 3 * MINUTE }
  ] }, parking: 16, total: 36 },
  { name: 'active session uses its start instead of periodic sync time', duration: 20 * MINUTE, runtime: {
    isTempParking: true, lastUpdateAt: NOW - 1000, parkingSessions: [{ startAt: NOW - 6 * MINUTE, endAt: null }]
  }, parking: 8, total: 28 },
  { name: 'completed plus active parking counts neither twice', duration: 20 * MINUTE, runtime: {
    isTempParking: true, lastUpdateAt: NOW - 1000, parkingSessions: [
      { startAt: NOW - 19 * MINUTE, endAt: NOW - 13 * MINUTE }, { startAt: NOW - 10 * MINUTE - 1, endAt: null }
    ]
  }, parking: 24, total: 44 },
  { name: 'legacy active parking without sessions', duration: 20 * MINUTE, runtime: { isTempParking: true, lastUpdateAt: NOW - 6 * MINUTE }, parking: 8, total: 28 },
  { name: 'invalid parking dates do not create charges', duration: 20 * MINUTE, runtime: { parkingSessions: [null, { startAt: null, endAt: NOW }, { startAt: 'invalid', endAt: NOW }, { startAt: NOW, endAt: NOW - 1 }] }, parking: 0, total: 20 },
  { name: 'raw distance past 1.5km remains billable despite display rounding', duration: 20 * MINUTE, distance: 1500.001, runtime: {}, parking: 0, total: 25 },
  { name: 'time rounds up at the minute boundary', duration: 20 * MINUTE + 1, runtime: {}, parking: 0, total: 20.5 },
  { name: 'deposit shortfall and integer cents', duration: 400 * MINUTE, runtime: {}, parking: 0, total: 210 }
];

for (const fixture of cases) {
  test(`page, Bridge and cloud settlement agree: ${fixture.name}`, async () => {
    const page = await pageEstimate(fixture);
    assert.equal(Number(page.data.totalFee), fixture.total);
    for (const bridge of [true, false]) {
      const settlement = await settle(fixture, bridge);
      assert.equal(settlement.total, fixture.total);
      assert.equal(settlement.fee.parkingFee.amount, fixture.parking);
      assert.equal(settlement.fee.timeFee.amount, Math.ceil(fixture.duration / MINUTE) * 0.5);
      assert.equal(settlement.originalAmountCents, Math.round(fixture.total * 100));
      assert.equal(settlement.effectiveAmountCents, Math.round(fixture.total * 100));
      assert.equal(settlement.refundAmount, Math.max(0, 200 - fixture.total));
      assert.equal(settlement.extraPayAmount, Math.max(0, fixture.total - 200));
      assert.equal(settlement.pricingVersion, 'v2_20261006_page');
    }
  });
}

test('leaving parking recalculates fees at the exact boundary before the next timer tick', async () => {
  const page = await pageEstimate({ duration: 20 * MINUTE, runtime: { isTempParking: true, parkingSessions: [{ startAt: NOW - 5 * MINUTE - 1, endAt: null }] } });
  page.data.currentParkingSessionFee = 0; // The display timer has not ticked yet.
  page.syncTripData = async () => {};
  page.fetchTripRuntimeId = async () => {
    const parking = require('../utils/tripPricing').parkingCharges({ parkingSessions: [{ startAt: NOW - 5 * MINUTE - 1, endAt: NOW }] }, NOW);
    page.setData({ isTempParking: false, accumulatedParkingFee: parking.completedAmount, currentParkingSessionFee: 0 });
  };
  await page.onTempParkingChange({ detail: { value: false } });
  page.calculateTotalFee();
  assert.equal(page.data.accumulatedParkingFee, 8);
  assert.equal(page.data.totalFee, '28.00');
});
