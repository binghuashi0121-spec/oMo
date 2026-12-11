const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { fixture } = require('../../deploy/cloudbase/scan-ride-simulation/test-fixture');
const { VEHICLE, APP_ID } = require('../../deploy/cloudbase/scan-ride-simulation/ride');
const root = path.resolve(__dirname, '../..');
let preview;
before(() => {
  preview = execFileSync(process.execPath, ['scripts/cloudbase/phase-one-simulation-preview/assemble.cjs','--ride'],
    { cwd: root, encoding: 'utf8' }).trim();
  assert.equal(path.dirname(preview), path.join(root,'.local-workspace'));
  assert.match(path.basename(preview), /^oumo-scan-ride-dev-\w+$/);
});
after(() => { if (preview) fs.rmSync(preview, { recursive: true, force: true }); });
function device() {
  const backend = fixture(), urls = [], calls = [], messages = [];
  const { context, token } = backend;
  const globalData = { envVersion: 'develop', cloudEnvId: context.ENV, environmentReady: true, isLoggedIn: true, phaseOneDbVerified: true };
  const app = { globalData, isLoggedIn: () => globalData.isLoggedIn, logout: () => { globalData.isLoggedIn = false; } };
  global.getApp = () => app;
  global.wx = {
    getAccountInfoSync: () => ({ miniProgram: { appId: APP_ID, envVersion: globalData.envVersion } }),
    getStorageSync: k => ({ token, isLoggedIn: true, loginProvider: 'wechat_phone' })[k],
    navigateTo: v => urls.push(v.url), redirectTo: v => urls.push(v.url), reLaunch: v => urls.push(v.url),
    showModal: v => messages.push(v.content), scanCode: v => { assert.equal(v.onlyFromCamera, true); v.success({ result: VEHICLE }); },
    cloud: { async callFunction({ name, config, data }) {
      assert.equal(name, 'scanRideSimulationPg'); assert.equal(config.env, context.ENV);
      calls.push(data.path); const result = await backend.call(data.path,data.data,{ event: data });
      return { result: JSON.parse(JSON.stringify(result)) };
    } }
  };
  function page(name) {
    let instance;
    global.Page = pageDefinition => {
      instance = { ...pageDefinition, data: structuredClone(pageDefinition.data || {}),
        setData(patch) { Object.assign(this.data, patch); } };
    };
    const file = path.join(preview,'pages',name,name + '.js');
    delete require.cache[require.resolve(file)]; require(file);
    return instance;
  }
  return { backend, app, page, urls, calls, messages };
}

test('normal homepage scan and parking switch drive one fixed simulation and read the server settlement', async () => {
  const d = device();
  d.page('shouye2').onScanCode(); assert.equal(d.urls.pop(),'/pages/shoudongshuru/shoudongshuru');
  d.page('shoudongshuru').onScan(); assert.match(d.urls.pop(), /querenyongche1\?ugvID=OMO_SIM_PHASE1_0001$/);
  const confirm = d.page('querenyongche1'); confirm.onLoad({ ugvID: VEHICLE }); await confirm.onShow();
  assert.equal(confirm.data.ready, true);
  await Promise.all([confirm.onClick_2(),confirm.onClick_2()]);
  const route = new URL(d.urls.pop(),'https://preview.invalid'); const tripId = route.searchParams.get('tripId');
  assert.equal(route.pathname,'/pages/jinhangzhong/jinhangzhong'); assert(tripId);
  assert.equal(d.calls.filter(p => p === '/trip/unlock').length,1);
  const active = d.page('jinhangzhong'); active.onLoad({ tripId }); await active.onShow();
  assert.equal(active.data.tripDurationStr,'00:00:00'); active.onEndTripTap(); assert.equal(active.data.showSafetyPopup,false);
  await active.onTempParkingChange({detail:{value:true}});
  assert.deepEqual([active.data.isTempParking,active.data.tripDurationStr,active.data.totalDistance],[true,'00:03:00','1.20']);
  // Reopening must restore the original order and server clock; no phone GPS increments.
  const reopened = d.page('jinhangzhong'); reopened.onLoad({tripId}); await reopened.onShow();
  assert.equal(reopened.data.stage,'parked');
  await reopened.onTempParkingChange({detail:{value:false}});
  assert.deepEqual([reopened.data.isTempParking,reopened.data.tripDurationStr,reopened.data.totalFee],[false,'00:09:00','22.50']);
  reopened.onEndTripTap(); reopened.onSafetyCheckConfirm();
  await Promise.all([reopened.onConfirmEndTrip(),reopened.onConfirmEndTrip()]);
  assert.match(d.urls.pop(),/tuikuan\/tuikuan\?tripId=/);
  const end = d.page('tuikuan'); end.onLoad({tripId}); await end.onShow();
  const record = end.data.record;
  assert.equal(record.orderNo,active.data.orderNo);
  assert.deepEqual([record.timeFee,record.distanceFee,record.parkingFee,record.totalFee,record.actual],
    ['6.00','15.00','8.00','29.00','0.00']);
  await confirm.onShow(); assert.equal(confirm.data.buttonText,'查看本次结算');
  await confirm.onClick_2(); assert.match(d.urls.pop(),/tuikuan\/tuikuan\?tripId=/);
  assert.equal(d.calls.filter(p => p === '/trip/end').length,1); assert.equal(d.messages.length,0);
});
test('guest, wrong QR, trial build, unauthorised bridge paths and invalid settlement stay blocked', async () => {
  const d = device(); d.app.globalData.isLoggedIn = false;
  const home = d.page('shouye2'); home.onScanCode(); assert.equal(home.data.showLoginMask,true);
  d.app.globalData.isLoggedIn = true;
  const confirm = d.page('querenyongche1'); confirm.onLoad({ ugvID: 'ANOTHER_CAR' }); await confirm.onShow();
  assert.equal(confirm.data.ready,false); assert.equal(d.calls.length,0);
  const api = require(path.join(preview,'utils/bridgeApi'));
  for (const path of ['/payment/orders', '/sendCommand','/trip/unlock']) {
    assert.notEqual((await api.callBridge({ path, method:'POST',data:{ugvID:VEHICLE} })).code,0);
  }
  d.app.globalData.envVersion = 'trial'; confirm.onLoad({ugvID:VEHICLE}); await confirm.onShow();
  assert.equal(confirm.data.ready,false); assert.equal(d.calls.length,0);
  d.app.globalData.envVersion = 'develop';const end = d.page('tuikuan'); end.onLoad({ tripId: 'wrong' }); await end.onShow();
  assert.equal(end.data.record,null);
});
test('a mutation with a missing acknowledgement reconciles the original order without repeating the action', async () => {
  const d = device(); await d.backend.start();const trip=(await d.backend.call('/trip/active')).data;
  const p=d.page('jinhangzhong');p.onLoad({tripId:trip.tripId});await p.onShow();
  const call = wx.cloud.callFunction;
  wx.cloud.callFunction = async function(v) {
    const r = await call(v);
    if (v.data.path === '/trip/runtime') throw Error('simulated timeout after commit');
    return r;
  };
  await p.onTempParkingChange({detail:{value:true}}); assert.equal(p.data.stage,'parked');
  assert.equal(d.calls.filter(n=>n==='/trip/runtime').length,1);
  const detail = (await d.backend.call('/trip/detail',{tripId:trip.tripId})).data;
  assert.equal(detail.runtime.parkingSessions.length,1);
});
