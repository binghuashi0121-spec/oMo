const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

function harness(name) {
  const file = path.resolve(__dirname, `../pages/${name}/${name}.js`);
  let definition, loggedIn = false, cloudRequest;
  const timers = new Map(), routes = [], storage = new Map();
  let nextTimer = 0, loading = 0;
  const app = { globalData: {}, isLoggedIn: () => loggedIn, setLoggedIn(value) { loggedIn = value; this.globalData.isLoggedIn = value; } };
  const wx = {
    getStorageSync: key => storage.get(key), setStorageSync: (key, value) => storage.set(key, value), removeStorageSync: key => storage.delete(key),
    getSystemInfoSync: () => ({}), showLoading() { loading++; }, hideLoading() { loading--; }, showToast() {},
    redirectTo: request => routes.push({ type: 'redirectTo', ...request }),
    navigateTo: request => routes.push({ type: 'navigateTo', ...request }),
    reLaunch: request => routes.push({ type: 'reLaunch', ...request }),
    navigateBack() { throw Error('Login must not return to the old stack'); },
    cloud: { callFunction(request) { cloudRequest = request; } }
  };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    Page(value) { definition = value; }, require: createRequire(file), getApp: () => app, wx, console,
    setTimeout(callback) { timers.set(++nextTimer, callback); return nextTimer; },
    clearTimeout: id => timers.delete(id), clearInterval() {}
  }, { filename: file });
  const page = { ...definition, data: structuredClone(definition.data), setData(value) { Object.assign(this.data, value); } };
  return { page, routes, timers, app, storage, setLoggedIn(value) { loggedIn = value; },
    get loading() { return loading; }, get request() { return cloudRequest; },
    runTimers() { const callbacks = [...timers.values()]; timers.clear(); callbacks.forEach(fn => fn()); } };
}

test('homepage login navigation rejects duplicates, permits retry and cancels on leave', () => {
  const h = harness('shouye2'), p = h.page;
  p.stopVehicleStatusPolling = () => {};
  p.onRequireLoginTap(); p.onRequireLoginTap();
  assert.equal(h.timers.size, 1);
  h.runTimers();
  assert.equal(h.routes.length, 1);
  const failed = h.routes[0];
  failed.fail(); failed.complete();
  assert.equal(p.data.loginLoading, false);
  assert.equal(p.data.showLoginMask, true);
  assert.equal(h.loading, 0);
  p.onRequireLoginTap();
  p.onHide(); h.runTimers();
  assert.equal(h.routes.length, 1);
  assert.equal(h.loading, 0);
});

test('homepage resets stale masks and preserves login-dependent recovery and entry routes', () => {
  const h = harness('shouye2'), p = h.page;
  let recovered = 0, cleared = 0;
  p.stopVehicleStatusPolling = () => {};
  p.refreshSuspendedTrip = () => recovered++;
  p.clearSuspendedTripEntry = () => cleared++;
  p.data.showLoginMask = true; p.data.loginLoading = true;
  p.onShow();
  assert.equal(p.data.showLoginMask, false);
  assert.equal(p.data.loginLoading, false);
  assert.equal(cleared, 1);
  p.onScanCode();
  assert.equal(h.routes.length, 0);
  assert.equal(p.data.showLoginMask, true);
  h.setLoggedIn(true); p.onShow();
  assert.equal(recovered, 1);
  assert.equal(p.data.showLoginMask, false);
  p.onScanCode(); p.onClick_1(); p.onClick_2();
  assert.deepEqual(h.routes.map(item => item.url), ['/pages/shoudongshuru/shoudongshuru', '/pages/jiaochejiemian/jiaochejiemian', '/pages/wode/wode']);
});

test('late login navigation callbacks cannot overwrite a resumed homepage', () => {
  const h = harness('shouye2'), p = h.page;
  p.stopVehicleStatusPolling = () => {};
  p.refreshSuspendedTrip = () => {};
  p.onRequireLoginTap(); h.runTimers();
  const old = h.routes[0];
  p.onHide(); h.setLoggedIn(true); p.onShow();
  old.fail(); old.complete();
  assert.equal(p.data.showLoginMask, false);
  assert.equal(p.data.loginLoading, false);
  assert.equal(h.loading, 0);
});

for (const method of ['onSubmitLogin', 'onQuickLogin']) {
  test(`${method}: success launches the sole home, preserving identity; failure stays put`, () => {
    const h = harness('dengluyemian'), p = h.page;
    p.data.phone = '13800000000'; p.data.code = '123456';
    p[method]();
    h.request.success({ result: { code: 1, msg: 'isolated failure' } });
    h.request.complete?.(); h.runTimers();
    assert.equal(h.routes.length, 0);
    p[method]();
    h.request.success({ result: { code: 0, data: { token: 'isolated-test-token', userInfo: {} } } });
    h.request.complete?.(); h.runTimers();
    assert.deepEqual(h.routes.map(({ type, url }) => ({ type, url })), [{ type: 'reLaunch', url: '/pages/shouye2/shouye2' }]);
    assert.equal(h.app.isLoggedIn(), method === 'onSubmitLogin');
    assert.equal(h.storage.has('guest_token'), method === 'onQuickLogin');
  });
}
