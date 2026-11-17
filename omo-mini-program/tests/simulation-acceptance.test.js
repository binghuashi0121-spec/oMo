const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { createSimulationDrive } = require('../utils/simulationDrive');

function pageHarness(handler, storage = {}, pageName = 'jinhangzhong') {
  const filename = path.resolve(__dirname, `../pages/${pageName}/${pageName}.js`);
  const localRequire = createRequire(filename);
  let definition;
  const wx = {
    getStorageSync: key => storage[key], setStorageSync: (key, value) => { storage[key] = value; },
    removeStorageSync: key => { delete storage[key]; }, showToast() {}, showModal() {}, reLaunch() {}
  };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    Page(value) { definition = value; },
    require(name) { return name === '../../utils/bridgeApi' ? { callBridge: handler, isBridgeSuccess: result => result?.code === 0 } : localRequire(name); },
    wx, Date, Math, console: { log() {}, warn() {}, error() {} }, setInterval: () => 1, clearInterval() {}, setTimeout: () => 1, clearTimeout() {}
  });
  const page = { ...definition, data: { ...definition.data, tripId: 'trip', runtimeId: 'runtime', trackedUgvID: 'OMO_SIM_0001' }, setData(value) { Object.assign(this.data, value); } };
  page._runtimeReady = true;
  return page;
}
const staging = { globalData: { cloudEnvId: 'omo-platform-staging-d5a30d0fd8f', envVersion: 'trial' } };

test('simulation driving is scoped, sequential and stops after 20 seconds', async () => {
  let now = 0;
  let tick;
  const calls = [];
  const state = [];
  const driver = createSimulationDrive({ vehicleId: 'OMO_SIM_0001', app: staging,
    send: async (type, command) => { calls.push({ type, command }); }, changed: value => state.push(value), failed: assert.fail,
    clock: () => now, schedule: callback => { tick = callback; return 1; }, cancel() {} });
  await driver.start();
  assert.equal(calls[0].command.mode, 1);
  assert.equal(calls[1].command.speed, 1);
  now = 20000;
  await tick();
  assert.equal(calls.at(-1).command.mode, 3);
  assert.deepEqual(state, [true, false]);
  const blocked = createSimulationDrive({ vehicleId: 'OMO_0008', app: staging, send: assert.fail, changed: assert.fail, failed: assert.fail });
  await blocked.start();
  await blocked.stop();
});

test('leaving during an in-flight move sends stop after that move, and never restarts', async () => {
  let release;
  const calls = [];
  const driver = createSimulationDrive({ vehicleId: 'OMO_SIM_0001', app: staging,
    send: async (type, command) => { calls.push(command); if (type === 'ugvSetMove') await new Promise(resolve => { release = resolve; }); },
    changed() {}, failed: assert.fail, schedule: assert.fail, cancel() {} });
  const starting = driver.start();
  await new Promise(resolve => setImmediate(resolve));
  const stopping = driver.stop();
  release();
  await Promise.all([starting, stopping]);
  assert.equal(calls.at(-1).mode, 3);
  assert.equal(calls.length, 3);
});

test('runtime retry across page recreation reuses the exact operation and adds no duplicated meters', async () => {
  const storage = {};
  const requests = [];
  let fail = true;
  const page = pageHarness(async request => {
    requests.push(request.data);
    if (fail) { fail = false; throw new Error('response lost'); }
    return { code: 0, data: { distanceMetersRaw: 25 } };
  }, storage);
  page.setData({ travelDistanceMeters: 25, lastSyncedDistanceMeters: 10 });
  await assert.rejects(page.syncTripData());
  const restored = pageHarness(async request => { requests.push(request.data); return { code: 0, data: { distanceMetersRaw: 25 } }; }, storage);
  restored.setData({ travelDistanceMeters: 25, lastSyncedDistanceMeters: 25 });
  await restored.syncTripData();
  assert.equal(requests[0].operationId, requests[1].operationId);
  assert.equal(requests[1].distanceIncrement, 15);
  assert.equal(restored.data.lastSyncedDistanceMeters, 25);
  assert.equal(storage.runtimePending_runtime, undefined);
});

test('parking waits for server confirmation and retains its state on failure', async () => {
  const page = pageHarness(async request => ({ code: request.data.parkingAction ? 503 : 0, msg: 'try again' }));
  page.syncTripData = async () => {};
  page.fetchTripRuntimeId = async () => {};
  const pending = page.onTempParkingChange({ detail: { value: true } });
  assert.equal(page.data.isTempParking, false);
  assert.equal(page.data.parkingSubmitting, true);
  await pending;
  assert.equal(page.data.isTempParking, false);
  assert.equal(page.data.parkingSubmitting, false);
});

test('ending flushes the final position and meters before the end request', async () => {
  const calls = [];
  const page = pageHarness(async request => {
    calls.push(request);
    return { code: 0, data: request.path === '/trip/end' ? { totalFee: 12 } : { distanceMetersRaw: 23 } };
  });
  page.setData({ travelDistanceMeters: 20, lastSyncedDistanceMeters: 10 });
  page.updateLocation = async () => { page.setData({ travelDistanceMeters: 23, totalDistance: '0.02' }); return true; };
  await page.onConfirmEndTrip();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls.map(item => item.path), ['/trip/runtime', '/trip/end']);
  assert.equal(calls[0].data.distanceIncrement, 13);
});

test('billing refresh displays adjustment and ignores an old hidden-page response', async () => {
  let release;
  const page = pageHarness(() => new Promise(resolve => { release = resolve; }), {}, 'mingxi');
  const loading = page.fetchTripDetails('trip');
  release({ code: 0, data: { trip: { _id: 'trip', orderNo: 'OM123', status: 'completed', cost: 10 }, settlement: {}, billing: { originalAmountCents: 1000, adjustmentAmountCents: -100, effectiveAmountCents: 900 } } });
  await loading;
  assert.equal(page.data.trip.displayOrderNo, 'OM123');
  assert.equal(page.data.trip.effectiveCostText, '9.00元');
  const old = page.fetchTripDetails('trip');
  page.onHide();
  release({ code: 0, data: { trip: { _id: 'trip', orderNo: 'stale' } } });
  await old;
  assert.equal(page.data.trip.displayOrderNo, 'OM123');
});


test('a failed final position refresh blocks settlement and allows retry', async () => {
  const page = pageHarness(async () => { throw new Error('network unavailable'); });
  page.updateLocation = async () => false;
  await page.onConfirmEndTrip();
  assert.equal(page.data.isLoading, false);
});
