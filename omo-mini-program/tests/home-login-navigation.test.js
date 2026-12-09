const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const OUMOU_APP_ID = 'wx5a2a75a6b09155e7';

function harness(name, appId = 'wx6443442c17eb3220') {
  const file = path.resolve(__dirname, `../pages/${name}/${name}.js`);
  let definition, loggedIn = false, cloudRequest, cloudImplementation;
  const timers = new Map(), routes = [], storage = new Map(), notices = [], warnings = [];
  let nextTimer = 0, loading = 0;
  const app = { globalData: {}, isLoggedIn: () => loggedIn, setLoggedIn(value) { loggedIn = value; this.globalData.isLoggedIn = value; } };
  const wx = {
    getAccountInfoSync: () => ({ miniProgram: { appId } }),
    getStorageSync: key => storage.get(key), setStorageSync: (key, value) => storage.set(key, value), removeStorageSync: key => storage.delete(key),
    getSystemInfoSync: () => ({}), showLoading() { loading++; }, hideLoading() { loading--; }, showToast: notice => notices.push(notice),
    redirectTo: request => routes.push({ type: 'redirectTo', ...request }),
    navigateTo: request => routes.push({ type: 'navigateTo', ...request }),
    reLaunch: request => routes.push({ type: 'reLaunch', ...request }),
    navigateBack() { throw Error('Login must not return to the old stack'); },
    cloud: { callFunction(request) { cloudRequest = request; return cloudImplementation?.(request); } }
  };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    Page(value) { definition = value; }, require: createRequire(file), getApp: () => app, wx,
    console: { ...console, warn: (...values) => warnings.push(values) },
    setTimeout(callback) { timers.set(++nextTimer, callback); return nextTimer; },
    clearTimeout: id => timers.delete(id), clearInterval() {}
  }, { filename: file });
  const page = { ...definition, data: structuredClone(definition.data), setData(value) { Object.assign(this.data, value); } };
  return { page, routes, timers, app, storage, notices, warnings, setLoggedIn(value) { loggedIn = value; },
    setCloudCall(callback) { cloudImplementation = callback; },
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

test('new AppID shows the native phone button on home and routes any old login link back to home', () => {
  const template = fs.readFileSync(path.resolve(__dirname, '../pages/shouye2/shouye2.wxml'), 'utf8');
  const [, dialog] = template.split('class="wechat-login-overlay"');
  assert.match(dialog, /<button[^>]+open-type="getPhoneNumber"[^>]+bindgetphonenumber="onWechatPhoneNumber"[^>]+disabled="{{loginLoading}}"/);
  assert.match(dialog, /bindtap="onDismissWechatLogin"/);
  assert.doesNotMatch(dialog, /<input|验证码|onRequireLoginTap/);
  const oldTemplate = fs.readFileSync(path.resolve(__dirname, '../pages/dengluyemian/dengluyemian.wxml'), 'utf8');
  assert.match(oldTemplate, /^<view wx:if="{{!useWechatPhoneLogin}}"/);

  const h = harness('dengluyemian', OUMOU_APP_ID);
  h.page.onLoad();
  assert.equal(h.page.data.useWechatPhoneLogin, true);
  assert.deepEqual(h.routes.map(({ type, url }) => ({ type, url })), [{ type: 'reLaunch', url: '/pages/shouye2/shouye2' }]);
  assert.equal(h.request, undefined);
  assert.equal(h.storage.size, 0);
  assert.equal(h.app.isLoggedIn(), false);
});

test('only the new AppID can tap the guest homepage without showing the login prompt', () => {
  const guest = harness('shouye2', OUMOU_APP_ID);
  guest.page.getUserLocation = () => {};
  guest.page.onLoad();
  guest.page.onHomeBackgroundTap();
  guest.page.onMapTap();
  assert.equal(guest.page.data.showLoginMask, false);
  for (const action of ['onScanCode', 'onClick_1', 'onClick_2']) {
    guest.page[action]();
    assert.equal(guest.page.data.showLoginMask, true);
    guest.page.onRequireLoginTap();
    guest.runTimers();
    assert.equal(guest.routes.length, 0);
    guest.page.onDismissWechatLogin();
    guest.page.onHomeBackgroundTap();
    assert.equal(guest.page.data.showLoginMask, false);
  }
  assert.equal(guest.request, undefined);
  assert.equal(guest.storage.size, 0);

  const old = harness('shouye2');
  old.page.getUserLocation = () => {};
  old.page.onLoad();
  old.page.onHomeBackgroundTap();
  assert.equal(old.page.data.showLoginMask, true);
});

test('a WeChat login transport failure closes the dialog and a fresh authorization can still complete login', async () => {
  const h = harness('shouye2', OUMOU_APP_ID), p = h.page;
  const env = 'omo-new-staging-d8fzvpuu8a129872';
  Object.assign(h.app.globalData, { cloudEnvId: env, envVersion: 'develop' });
  p.onLoad();
  p.onScanCode();
  let calls = 0;
  h.setCloudCall(async () => {
    calls++;
    throw { errCode: -1, errMsg: 'cloud.callFunction:fail errCode: -601034, request ID: abcdefab-0000-4000-8000-0123456789ab (callId: 1796731334958-0.701427421), private provider detail' };
  });

  const failed = p.onWechatPhoneNumber({ detail: { code: 'first-authorization-fixture' } });
  assert.equal(p.data.loginLoading, true);
  p.onDismissWechatLogin();
  assert.equal(p.data.showLoginMask, true);
  await p.onWechatPhoneNumber({ detail: { code: 'duplicate-fixture' } });
  assert.equal(calls, 1);
  await failed;

  assert.equal(p.data.showLoginMask, false);
  assert.equal(p.data.loginLoading, false);
  assert.equal(h.app.isLoggedIn(), false);
  assert.equal(h.storage.size, 0);
  assert.equal(h.routes.length, 0);
  assert.equal(h.notices.at(-1).title, '暂时无法登录，请稍后重试');
  assert.equal(h.warnings.length, 1);
  assert.equal(h.warnings[0][1].errCode, -601034);
  assert.equal(h.warnings[0][1].requestId, 'abcdefab-0000-4000-8000-0123456789ab');
  assert.equal(h.warnings[0][1].callId, '1796731334958-0.701427421');
  assert.doesNotMatch(JSON.stringify(h.warnings), /first-authorization-fixture|private provider detail/);

  p.onClick_1();
  assert.equal(p.data.showLoginMask, true);
  const token = `session_${'a'.repeat(64)}`;
  const actions = [];
  h.setCloudCall(async ({ name, config, data }) => {
    assert.equal(name, 'loginWithPhonePg');
    assert.equal(config.env, env);
    actions.push(data.action);
    if (data.action === 'wechatPhoneLogin') {
      assert.equal(data.code, 'fresh-authorization-fixture');
      return { result: { code: 0, data: { token, userInfo: { _id: 'fixture-user' } } } };
    }
    assert.equal(data.token, token);
    return { result: { code: 0, data: { purpose: 'phase1-login-acceptance' } } };
  });
  await p.onWechatPhoneNumber({ detail: { code: 'fresh-authorization-fixture' } });
  assert.deepEqual(actions, ['wechatPhoneLogin', 'wechatPhaseOneRead']);
  assert.equal(h.app.isLoggedIn(), true);
  assert.equal(h.app.globalData.phaseOneDbVerified, true);
  assert.equal(p.data.showLoginMask, false);
  assert.equal(p.data.loginLoading, false);
  assert.equal(h.notices.at(-1).title, '登录和目标库读取通过');
});

test('canceling phone authorization or receiving a business rejection keeps the guest on home', async () => {
  const h = harness('shouye2', OUMOU_APP_ID), p = h.page;
  Object.assign(h.app.globalData, { cloudEnvId: 'omo-new-staging-d8fzvpuu8a129872', envVersion: 'trial' });
  p.onLoad();
  p.onClick_2();
  await p.onWechatPhoneNumber({ detail: { errMsg: 'getPhoneNumber:fail user deny' } });
  assert.equal(p.data.showLoginMask, false);
  assert.equal(h.request, undefined);
  assert.equal(h.notices.length, 0);

  p.onClick_2();
  h.setCloudCall(async () => ({ requestID: 'abcdefab-0000-4000-8000-0123456789ab',
    result: { code: 503, msg: 'Private provider detail' } }));
  await p.onWechatPhoneNumber({ detail: { code: 'consented-authorization-fixture' } });
  assert.equal(p.data.showLoginMask, false);
  assert.equal(p.data.loginLoading, false);
  assert.equal(h.app.isLoggedIn(), false);
  assert.equal(h.storage.size, 0);
  assert.equal(h.routes.length, 0);
  assert.equal(h.notices.at(-1).title, '暂时无法登录，请稍后重试');
  assert.equal(h.warnings.length, 0);
});

test('expired account actions request the home login prompt once without performing the action', () => {
  const account = harness('wode', OUMOU_APP_ID);
  account.page.data.isLoggedIn = true; // The page may still show the old session.
  account.page.onClick();
  account.page.onClick_1();
  const homeWithPrompt = '/pages/shouye2/shouye2?promptLogin=1';
  assert.deepEqual(account.routes.map(({ type, url }) => ({ type, url })), [
    { type: 'reLaunch', url: homeWithPrompt }, { type: 'reLaunch', url: homeWithPrompt }
  ]);

  const options = Object.fromEntries(new URLSearchParams(account.routes[0].url.split('?')[1]));
  const home = harness('shouye2', OUMOU_APP_ID);
  home.page.getUserLocation = () => {};
  home.page.refreshSuspendedTrip = () => {};
  home.page.onLoad(options);
  home.page.onShow();
  assert.equal(home.page.data.showLoginMask, true);
  home.page.onDismissWechatLogin();
  home.page.onShow();
  assert.equal(home.page.data.showLoginMask, false);
  home.page.onScanCode();
  home.setLoggedIn(true);
  home.page.onShow();
  assert.equal(home.page.data.showLoginMask, false);
  assert.equal(home.page.data.isLoggedIn, true);
  assert.equal(home.routes.length, 0);
});

for (const method of ['onSubmitLogin', 'onQuickLogin']) {
  test(`${method}: success launches the sole home, preserving identity; failure stays put`, () => {
    const h = harness('dengluyemian'), p = h.page;
    p.onLoad();
    assert.equal(p.data.useWechatPhoneLogin, false);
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
