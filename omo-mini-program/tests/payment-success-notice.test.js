const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { eligible, createPaymentSuccessNotice } = require('../utils/paymentSuccessNotice');
const payment = (status = 'waiting_pickup') => ({ paymentId: 'pay-real-1', status: 'success', fulfillmentStatus: 'ready', ugvID: 'OMO_0008', trip: { tripId: 'trip-1', ugvID: 'OMO_0008', status } });
function storage() {
  const data = {};
  return { getStorageSync: key => data[key], setStorageSync: (key, value) => { data[key] = value; } };
}
test('only ready server payments for a real vehicle qualify, never refunds or unknown status', () => {
  assert.equal(eligible(payment()), true);
  assert.equal(eligible(payment('active')), true);
  for (const value of [null, {}, { ...payment(), status: 'pending' }, { ...payment(), fulfillmentStatus: 'pending' }, { ...payment(), paymentId: '' }, { ...payment(), isSimulation: true }, { ...payment(), isMock: true }, payment('ended'), { ...payment(), ugvID: 'OTHER' }, { ...payment(), trip: { ...payment().trip, ugvID: 'OMO_SIM_0001' } }, ...['pending', 'success', 'failed', 'closed'].map(refundStatus => ({ ...payment(), refundStatus }))]) assert.equal(eligible(value), false);
});
test('handoff requires matching trip, vehicle and destination; dedup survives recreation', () => {
  const platform = storage(); const notice = createPaymentSuccessNotice();
  notice.queue(payment(), platform);
  for (const args of [['other', 'OMO_0008', 'waiting_pickup'], ['trip-1', 'OTHER', 'waiting_pickup'], ['trip-1', 'OMO_0008', 'active']]) assert.equal(notice.take(...args, platform), false);
  assert.equal(notice.take('trip-1', 'OMO_0008', 'waiting_pickup', platform), true);
  assert.equal(notice.take('trip-1', 'OMO_0008', 'waiting_pickup', platform), false);
  assert.equal(createPaymentSuccessNotice().queue(payment(), platform), null);
});
test('expiry, navigation failure and invalid handoff clear the pending notice', () => {
  let now = 100; const notice = createPaymentSuccessNotice({ now: () => now }); const platform = storage();
  notice.queue(payment(), platform); now += 300001;
  assert.equal(notice.take('trip-1', 'OMO_0008', 'waiting_pickup', platform), false);
  const ticket = notice.queue(payment(), platform); notice.clear(ticket);
  assert.equal(notice.take('trip-1', 'OMO_0008', 'waiting_pickup', platform), false);
  notice.queue(payment(), platform); notice.queue(null, platform);
  assert.equal(notice.take('trip-1', 'OMO_0008', 'waiting_pickup', platform), false);
});
test('storage failure cannot block navigation or cause repeated display in the same session', () => {
  const platform = { getStorageSync() { throw Error('read'); }, setStorageSync() { throw Error('write'); } };
  const notice = createPaymentSuccessNotice(); notice.queue(payment(), platform);
  assert.equal(notice.take('trip-1', 'OMO_0008', 'waiting_pickup', platform), true);
  assert.equal(notice.queue(payment(), platform), null);
});
function loadPage(name, notice, platform, { bridgeRequest, schedule = setTimeout } = {}) {
  const filename = path.resolve(__dirname, `../pages/${name}/${name}.js`);
  const localRequire = createRequire(filename); let definition;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    require(request) {
      if (request === '../../utils/paymentSuccessNotice') return { paymentSuccessNotice: notice };
      const loaded = localRequire(request);
      if (request === '../../utils/bridgeApi' && bridgeRequest) return { ...loaded, callBridge: bridgeRequest };
      return loaded;
    },
    Page(value) { definition = value; }, wx: platform, console, Date, setTimeout: schedule, clearTimeout, setInterval, clearInterval
  }, { filename });
  return { ...definition, data: { ...definition.data }, setData(values) { Object.assign(this.data, values); } };
}
for (const status of ['waiting_pickup', 'active']) test(`real payment ${status}: original command order/navigation retained and dismiss is display only`, async () => {
  const events = []; const notice = createPaymentSuccessNotice(); const platform = { ...storage(), showLoading() {}, hideLoading() {}, showModal() { throw Error('unexpected modal'); }, reLaunch(options) { events.push(options.url); } };
  const page = loadPage('zhifu', notice, platform); page.data.ugvID = 'OMO_0008';
  page.paymentFlow = () => ({ pay: async () => payment(status) });
  page.sendVehicleCommand = (id, type, command, done) => { events.push('command'); assert.equal(notice.take('trip-1', 'OMO_0008', status, platform), false); done(true); };
  await page.payRealDeposit();
  assert.equal(events.length, status === 'active' ? 1 : 2);
  assert.equal(events[0], status === 'active' ? '/pages/jinhangzhong/jinhangzhong?tripId=trip-1&ugvID=OMO_0008' : 'command');
  const target = loadPage(status === 'active' ? 'jinhangzhong' : 'dengdaiquche', notice, platform);
  target.setData({ tripId: 'trip-1', trackedUgvID: 'OMO_0008' }); target.showConfirmedPaymentNotice();
  assert.equal(target.data.showPaymentSuccess, true);
  target.blockPaymentSuccessTouch(); assert.equal(target.data.showPaymentSuccess, true);
  target.dismissPaymentSuccess(); assert.equal(target.data.showPaymentSuccess, false);
  target.showConfirmedPaymentNotice(); assert.equal(target.data.showPaymentSuccess, false);
  assert.equal(events.length, status === 'active' ? 1 : 2, 'closing does not navigate or issue commands');
});
test('command failure does not queue success and failed navigation clears handoff', async () => {
  const notice = createPaymentSuccessNotice(); const platform = { ...storage(), showLoading() {}, hideLoading() {}, reLaunch(options) { options.fail(); } };
  const page = loadPage('zhifu', notice, platform); page.data.ugvID = 'OMO_0008';
  page.paymentFlow = () => ({ pay: async () => payment() });
  let failed = 0; page.handleVehicleCommandFailure = () => { failed++; };
  page.sendVehicleCommand = (id, type, command, done) => done(false, {});
  await page.payRealDeposit(); assert.equal(failed, 1);
  assert.equal(notice.take('trip-1', 'OMO_0008', 'waiting_pickup', platform), false);
  page.enterExistingTrip(payment('active').trip, payment('active'));
  assert.equal(notice.take('trip-1', 'OMO_0008', 'active', platform), false);
});

for (const cancel of [false, true]) {
  test(`paid pickup command failure ${cancel ? 'requests cancellation after confirmation' : 'returns to waiting without cancelling'}`, async () => {
    const notice = createPaymentSuccessNotice();
    const requests = [], toasts = [];
    let modal, navigate;
    const navigation = new Promise(resolve => { navigate = resolve; });
    const platform = {
      ...storage(), showLoading() {}, hideLoading() {},
      showModal(options) { modal = options; },
      showToast(options) { toasts.push(options.title); },
      removeStorageSync(key) { this.setStorageSync(key, null); },
      reLaunch(options) { navigate(options.url); }
    };
    const page = loadPage('zhifu', notice, platform, {
      bridgeRequest: async ({ path, method, data }) => {
        requests.push({ path, method, tripId: data.tripId });
        return { code: 0, data: { refundStatus: 'requested' } };
      },
      schedule(callback) { callback(); }
    });
    page.data.ugvID = 'OMO_0008';
    page.paymentFlow = () => ({ pay: async () => payment() });
    page.sendVehicleCommand = (_id, _type, _command, done) => done(false, { code: 'BRIDGE_REQUEST_FAILED' });
    await page.payRealDeposit();
    assert.equal(modal.confirmText, '取消订单');
    assert.equal(modal.cancelText, '返回等待页');
    assert.equal(requests.length, 0);
    modal.success({ confirm: cancel });
    if (cancel) {
      assert.equal(await navigation, '/pages/shouye2/shouye2');
      assert.deepEqual(requests, [{ path: '/trip/cancel', method: 'POST', tripId: 'trip-1' }]);
      assert.deepEqual(toasts, ['已申请取消退款']);
    } else {
      assert.equal(await navigation, '/pages/dengdaiquche/dengdaiquche?tripId=trip-1&ugvID=OMO_0008');
      assert.equal(requests.length, 0);
    }
  });
}
