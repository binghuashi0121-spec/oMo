const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');

const repo = path.resolve(__dirname, '../..');
const appId = 'wx5a2a75a6b09155e7';
const envId = 'omo-new-staging-d8fzvpuu8a129872';
const token = 'session_' + 'a'.repeat(64);
let preview, pageFile;
before(() => {
  preview = execFileSync(process.execPath, ['scripts/cloudbase/phase-one-simulation-preview/assemble.cjs', '--cashier'],
    { cwd: repo, encoding: 'utf8' }).trim();
  assert.equal(path.dirname(preview), path.resolve(repo, '.local-workspace'));
  assert.match(path.basename(preview), /^oumo-device-cashier-dev-\w+$/);
  pageFile = path.join(preview, 'pages/device-cashier/index.js');
});
after(() => { if (pageFile) fs.rmSync(preview, { recursive: true, force: true }); });

function fixture(options = {}) {
  const app = { globalData: { cloudEnvId: envId, envVersion: 'develop', environmentReady: true,
    isLoggedIn: true, phaseOneDbVerified: true }, logout() { this.globalData.isLoggedIn = false; } };
  const storage = new Map(Object.entries({ token, loginProvider: 'wechat_phone', isLoggedIn: true }));
  const calls = [], prompts = [], updates = [];
  const states = { cancel: options.cancel || 'empty', pay: options.pay || 'empty' };
  const order = purpose => ({
    purpose, amountFen: 100, outTradeNo: 'fixture_' + purpose, status: states[purpose], refundStatus: null,
    prepareEnabled: purpose === 'cancel' || (states.cancel === 'closed' && options.payEnabled !== false),
    notificationReceived: states[purpose] === 'success'
  });
  const wx = {
    getAccountInfoSync: () => ({ miniProgram: { appId: options.appId || appId, envVersion: options.version || 'develop' } }),
    getStorageSync: key => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    cloud: { async callFunction({ name, config, data }) {
      assert.equal(name, 'deviceCashierAcceptance');
      assert.equal(config.env, envId);
      assert.equal(data.token, token);
      assert.deepEqual(Object.keys(data).sort(), ['action', 'purpose', 'token']);
      const { action, purpose } = data;
      calls.push([action, purpose]);
      if (options.errorCode) return { result: { code: options.errorCode } };
      if (action === 'prepare') {
        if (options.beforePrepare) await options.beforePrepare(storage);
        states[purpose] = 'pending';
      }
      if (action === 'close') {
        assert.equal(purpose, 'cancel');
        states.cancel = 'closed';
      }
      const result = order(purpose);
      if (action === 'prepare') {
        result.clientPayment = { timeStamp: '1800000000', nonceStr: 'fixtureNonce', signType: 'RSA',
          package: 'prepay_id=fixtureOnly', paySign: 'bG9jYWw=' };
        Object.assign(result, options.prepareChanges);
      }
      return { result: { code: 0, data: result } };
    } },
    requestPayment(params) {
      prompts.push(params);
      if (options.outcome === 'success') params.success({ errMsg: 'requestPayment:ok' });
      else params.fail({ errMsg: options.outcome || 'requestPayment:fail cancel' });
    }
  };
  let page;
  const imports = createRequire(pageFile);
  vm.runInNewContext(fs.readFileSync(pageFile, 'utf8'), {
    wx, getApp: () => app, Page: def => { page = def; },
    require: name => {
      const { readPhaseOneSimulationAccess } = imports(name);
      return { readPhaseOneSimulationAccess: current => readPhaseOneSimulationAccess(current, wx) };
    }
  });
  page.setData = update => { updates.push(update); Object.assign(page.data, update); };
  return { page, app, storage, calls, prompts, states, updates };
}

test('only the isolated project includes the cashier route and targets the new AppID', () => {
  const parse = file => JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(parse(path.join(preview, 'project.config.json')).appid, appId);
  assert.equal(parse(path.join(preview, 'app.json')).pages[1], 'pages/device-cashier/index');
  assert.equal(parse(path.join(repo, 'omo-mini-program/app.json')).pages.includes('pages/device-cashier/index'), false);
  assert.match(fs.readFileSync(path.join(preview, 'pages/shouye2/shouye2.wxml'), 'utf8'), /微信支付联调/);
  assert.equal(fs.existsSync(path.join(preview, 'cloudfunctions')), false);
});

test('opening the page reads only both target orders, and a trial build cannot call the service', async () => {
  const f = fixture();
  await f.page.onShow();
  assert.deepEqual(f.calls, [['status', 'cancel'], ['status', 'pay']]);
  assert.equal(f.prompts.length, 0);
  const blocked = fixture({ version: 'trial' });
  await blocked.page.onShow();
  assert.equal(blocked.page.data.blockReason, 'build');
  assert.equal(blocked.calls.length, 0);
  const expired = fixture({ errorCode: 401 });
  await expired.page.onShow();
  assert.equal(expired.page.data.blockReason, 'login');
  assert.equal(expired.app.globalData.isLoggedIn, false);
});

test('explicit cancellation of the first cashier requests closure once, including under double tap', async () => {
  const f = fixture();
  await f.page.onShow();
  await Promise.all([f.page.openCancelCashier(), f.page.openCancelCashier()]);
  assert.equal(f.prompts.length, 1);
  assert.deepEqual(f.calls.filter(([action]) => action !== 'status'), [['prepare', 'cancel'], ['close', 'cancel']]);
  assert.equal(f.page.data.cancel.status, 'closed');
  assert.equal(f.page.data.pay.status, 'empty');
  assert.doesNotMatch(JSON.stringify(f.updates), /prepay_id|paySign|session_/);
});

test('ambiguous cashier failure leaves the first order for explicit recovery; no automatic second order', async () => {
  const f = fixture({ outcome: 'requestPayment:fail network error' });
  await f.page.onShow();
  await f.page.openCancelCashier();
  assert.equal(f.page.data.cancel.status, 'pending');
  assert.equal(f.calls.some(([action]) => action === 'close'), false);
  await f.page.openPayCashier();
  assert.equal(f.prompts.length, 1);
  await f.page.closeUnpaid();
  assert.equal(f.page.data.cancel.status, 'closed');
});

test('paid order requires the first order to be closed and the server to enable payment', async () => {
  const f = fixture({ cancel: 'closed', payEnabled: false });
  await f.page.onShow();
  await f.page.openPayCashier();
  assert.equal(f.prompts.length, 0);
  assert.equal(f.calls.some(([action]) => action === 'prepare'), false);
});

test('cashier success does not mark a remote order paid or reopen it before notification', async () => {
  const f = fixture({ cancel: 'closed', outcome: 'success' });
  await f.page.onShow();
  await f.page.openPayCashier();
  assert.equal(f.page.data.pay.status, 'pending');
  assert.equal(f.page.data.pay.received, false);
  await f.page.openPayCashier();
  assert.equal(f.prompts.length, 1);
  assert.equal(f.calls.some(([action]) => action === 'close'), false);
  f.states.pay = 'success';
  await f.page.refresh();
  assert.equal(f.page.data.pay.received, true);
  assert.equal(f.page.data.pay.status, 'success');
});

test('exiting the actual payment cashier never closes it or asks for a refund', async () => {
  const f = fixture({ cancel: 'closed' });
  await f.page.onShow();
  await f.page.openPayCashier();
  assert.deepEqual(f.calls.filter(([action]) => action !== 'status'), [['prepare', 'pay']]);
  assert.equal(f.page.data.pay.status, 'pending');
});

test('rejects a changed amount or order number, wrong purpose and a session switch before the cashier', async () => {
  for (const change of [{ amountFen: 20000 }, { outTradeNo: 'different' }, { purpose: 'cancel' },
    { clientPayment: { signType: 'MD5' } }]) {
    const f = fixture({ cancel: 'closed', prepareChanges: change });
    await f.page.onShow();
    await f.page.openPayCashier();
    assert.equal(f.prompts.length, 0);
    assert.equal(f.page.data.confirmed, false);
  }
  const switched = fixture({ cancel: 'closed', beforePrepare: storage => storage.delete('token') });
  await switched.page.onShow();
  await switched.page.openPayCashier();
  assert.equal(switched.prompts.length, 0);
  assert.equal(switched.page.data.blockReason, 'login');
});
