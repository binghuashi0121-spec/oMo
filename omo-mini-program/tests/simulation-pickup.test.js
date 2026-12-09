const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { isSimulationVehicle, simulationPickup } = require('../utils/simulationContext');
const app = { globalData: { cloudEnvId: 'omo-platform-staging-d5a30d0fd8f', envVersion: 'develop' } };
const pickup = { gcj02: { latitude: 29.7, longitude: 106.8 }, wgs84: { latitude: 29.703, longitude: 106.796 } };

test('virtual pickup is restricted to the exact simulation vehicle and test environment', () => {
  assert.equal(isSimulationVehicle('OMO_SIM_0001', app), true);
  assert.equal(isSimulationVehicle('OMO_0008', app), false);
  assert.equal(isSimulationVehicle('OMO_SIM_0001', { globalData: { ...app.globalData, envVersion: 'release' } }), false);
  assert.equal(simulationPickup({ data: { simulation: false, ugvID: 'OMO_SIM_0001', simulationPickup: pickup } }), null);
  const company = { globalData: { cloudEnvId: 'omo-new-staging-d8fzvpuu8a129872', envVersion: 'develop', phaseOneDbVerified: true } };
  assert.equal(isSimulationVehicle('OMO_SIM_PHASE1_0001', company), true);
  assert.equal(isSimulationVehicle('OMO_SIM_0001', company), false);
  assert.equal(simulationPickup({ simulation: true, ugvID: 'OMO_SIM_PHASE1_0001', simulationPickup: pickup }, company), pickup);
});

test('waiting simulator uses its server scene even when local scenic pickup is in another city', () => {
  const file = path.resolve(__dirname, '../pages/dengdaiquche/dengdaiquche.js');
  const localRequire = createRequire(file);
  let definition;
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    require: localRequire, Page(value) { definition = value; }, getApp: () => app,
    wx: {}, console: { log() {}, warn() {}, info() {} }, Date, setInterval() {}, setTimeout() {}
  });
  let started = 0;
  const page = { ...definition, data: { ...definition.data, trackedUgvID: 'OMO_SIM_0001', pickupLat: 28.17, pickupLng: 112.94 },
    setData(values) { Object.assign(this.data, values); }, initMapCenter() {}, ensureAutoDrivingStarted() { started++; } };
  // Imported helper runs in Node here; pass the actual app into its default environment.
  const previous = global.getApp; global.getApp = () => app;
  try {
    page.applySimulationPickup({ code: 0, data: { ugvID: 'OMO_SIM_0001', simulation: true, simulationPickup: pickup } });
    assert.equal(page.data.pickupLat, pickup.gcj02.latitude);
    assert.equal(page.data.pickupLng, pickup.gcj02.longitude);
    assert.equal(page.data.pickupWgs84Lat, pickup.wgs84.latitude);
    assert.equal(page._simulationPickupReady, true);
    assert.equal(started, 1);
  } finally { if (previous === undefined) delete global.getApp; else global.getApp = previous; }
});
