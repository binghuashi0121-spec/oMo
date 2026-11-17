const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

for (const pageName of ['dengdaiquche', 'jinhangzhong', 'shouye2']) {
  test(`${pageName}: an old request cannot paint a position after hide and resume`, async () => {
    const file = path.resolve(__dirname, `../pages/${pageName}/${pageName}.js`);
    const localRequire = createRequire(file);
    const pending = [];
    const requests = [];
    let definition;
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
      Page(value) { definition = value; },
      require(name) { return name === '../../utils/bridgeApi' ? { callBridge: options => { requests.push(options); return new Promise(resolve => pending.push(resolve)); }, isBridgeSuccess: result => result?.code === 0 } : localRequire(name); },
      wx: { getStorageSync() { return {}; } },
      console: { warn() {}, log() {}, info() {} }, Date, setInterval: () => 1, clearInterval() {}, setTimeout: () => 1, clearTimeout() {}
    }, { filename: file });
    const page = { ...definition, data: { ...definition.data, trackedUgvID: 'OMO_SIM_0001', isTracking: true }, setData(values) { Object.assign(this.data, values); } };
    page.stopMoveHeartbeat = () => {};
    page.syncVehicleModeState = () => {};
    page.ensureAutoDrivingStarted = () => {};
    page._runtimeReady = true;
    page._vehiclePollingActive = true;
    const fetch = pageName === 'jinhangzhong' ? 'updateLocation' : 'fetchRealtimeVehicleStatus';
    page[fetch]();
    assert.equal(pending.length, 1);
    if (pageName === 'shouye2') assert.equal(requests[0].path, '/vehicles/available', 'homepage without an owned trip uses available vehicles, not the ownership-only status API');
    if (pageName === 'shouye2') page.stopVehicleStatusPolling();
    else page.onHide();
    page._positionHidden = false;
    page._vehiclePollingActive = true;
    pending[0]({ code: 0, data: { latitude: 28, longitude: 112, lastReportAt: Date.now(), statusInfo: { coordSystem: 'gcj02' } } });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(page._lastPositionTimestamp, undefined);
    assert.equal(page.data.positionStatusText, undefined);
    assert.equal(page._vehicleStatusRequesting, false);
    if (pageName === 'shouye2') page.data.suspendedTrip = { ugvID: 'OMO_SIM_0001' };
    page[fetch]();
    if (pageName === 'shouye2') assert.equal(requests[1].path, '/vehicleStatus');
    assert.equal(pending.length, 2, 'resume can issue a fresh request');
    pending[1]({ code: 409, msg: 'stale', data: null });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(page._vehicleStatusRequesting, false);
    assert.match(page.data.positionStatusText, /定位暂不可用/);
  });
}
