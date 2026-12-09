const test=require('node:test'), assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const { STAGING, isAcceptanceEnvironment } = require('../utils/paymentAcceptanceApi');
function page(environment, enabled = true, amountFen = 20000, options = {}) {
  let definition, modal, calls = 0, recoveries = 0;
  let identityConfig = options.identityPreparation;
  const storage = options.storage || new Map();
  const identityRequests = [];
  const containerRequests = [];
  let clipboard;
  const context = {
    Page(value) { definition = value; },
    getApp: () => ({ globalData: environment }),
    setTimeout: options.setTimeout || setTimeout,
    clearTimeout: options.clearTimeout || clearTimeout,
    wx: {
      cloud: options.cloudUnavailable ? undefined : {
        async callFunction(request) {
          identityRequests.push(JSON.parse(JSON.stringify(request)));
          if (!options.identityResponder) throw new Error('no network');
          return { result: await options.identityResponder(request) };
        }
      },
      getStorageSync(key) {
        if (options.storageUnavailable) throw new Error('local storage unavailable');
        return storage.get(key) || '';
      },
      setStorageSync(key, value) {
        if (options.storageUnavailable) throw new Error('local storage unavailable');
        storage.set(key, JSON.parse(JSON.stringify(value)));
      },
      showModal(value) { modal = value; },
      requestPayment() { throw new Error('Unexpected cashier access'); },
      setClipboardData(value) { clipboard = value.data; value.success(); },
      showToast() {}
    },
    require(name) {
      if (name.includes('AcceptanceApi')) return {
        STAGING, isAcceptanceEnvironment,
        verifyCheckoutIdentity: options.checkoutResponder,
        async callPaymentAcceptance(request) {
          containerRequests.push(request);
          throw new Error('Unexpected direct container identity request');
        }
      };
      if (name.includes('AcceptanceFlow')) return {
        createAcceptanceFlow: () => ({
          async pay() { calls += 1; return null; },
          async config() {
            if (options.configResponder) return options.configResponder();
            return { enabled, amountFen, maximumOrders: 2, maximumTotalFen: amountFen * 2, identityPreparation: identityConfig };
          },
          async recover() { recoveries += 1; return null; },
          markReceipt() {}
        })
      };
      return { paymentStatusText: () => '' };
    }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../pages/payment_acceptance/payment_acceptance.js'), 'utf8'), context);
  definition.data = { ...definition.data };
  definition.setData = patch => Object.assign(definition.data, patch);
  return {
    p: definition, storage, identityRequests, containerRequests,
    modal: () => modal, calls: () => calls, recoveries: () => recoveries, clipboard: () => clipboard,
    setIdentityConfig(value) { identityConfig = value; }
  };
}
test('internal page rejects release/production and never creates a flow or starts cashier on show',()=>{
  for(const env of [{environmentReady:true,cloudEnvId:'production',envVersion:'trial'},{environmentReady:true,cloudEnvId:'omo-platform-staging-d5a30d0fd8f',envVersion:'release'}]) {
    const f=page(env);f.p.onLoad();f.p.onShow();assert.equal(f.p.data.available,false);assert.equal(f.p.flow,undefined);assert.equal(f.calls(),0);
    assert.equal(f.identityRequests.length,0);
  }
});
test('one-yuan page uses server limits in the label and confirmation',async()=>{
  const f=page({environmentReady:true,cloudEnvId:STAGING,envVersion:'trial'},true,100);
  f.p.onLoad();await f.p.refresh();f.p.pay();
  assert.equal(f.p.data.amountText,'1');assert.equal(f.p.data.maximumTotalText,'2');
  assert.match(f.modal().content,/1元真实付款/);assert.match(f.modal().content,/累计2元/);
  assert.doesNotMatch(f.modal().content,/200元/);assert.equal(f.calls(),0);
});
test('unknown server amount leaves the page closed',async()=>{
  const f=page({environmentReady:true,cloudEnvId:STAGING,envVersion:'trial'},true,200);
  f.p.onLoad();await f.p.refresh();f.p.pay();
  assert.equal(f.p.data.enabled,false);assert.equal(f.modal(),undefined);assert.equal(f.calls(),0);
});
test('closed page can be refreshed without recovery or a cashier prompt',async()=>{
  const f=page({environmentReady:true,cloudEnvId:STAGING,envVersion:'trial'},false);
  f.p.onLoad();await f.p.refresh();await f.p.refresh();f.p.pay();f.p.cancel();
  assert.equal(f.p.data.message,'收款未开启');assert.equal(f.p.data.enabled,false);
  assert.equal(f.recoveries(),0);assert.equal(f.calls(),0);assert.equal(f.modal(),undefined);
  assert.equal(f.identityRequests.length, 0);
});
test('page needs explicit modal confirmation; cancel does not initiate payment',async()=>{
  const f=page({environmentReady:true,cloudEnvId:'omo-platform-staging-d5a30d0fd8f',envVersion:'trial'});f.p.onLoad();await f.p.refresh();
  f.p.pay();assert.match(f.modal().content,/200元真实付款/);f.modal().success({confirm:false});assert.equal(f.calls(),0);
  f.modal().success({confirm:true});await new Promise(resolve=>setImmediate(resolve));assert.equal(f.calls(),1);
});


const trialEnvironment = { environmentReady: true, cloudEnvId: STAGING, envVersion: 'trial' };
const identityStorageKey = `payment_acceptance_identity:${STAGING}`;
const preparationRef = 'I0123456789abcdef0123456789ab';
const identityWindow = () => ({ enabled: true, sessionRef: 'setup-session-one', expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString() });
const identityRecord = (status = 'pending') => ({ preparationRef, status, expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString() });
const identityResult = status => ({ code: 0, data: identityRecord(status) });

test('checkout verification restores from the server on reentry with collection off', async () => {
  const storage = new Map([[identityStorageKey, { preparationRef, sessionRef: 'setup-session-one' }]]);
  let checks = 0;
  const options = {
    storage, identityResponder: () => identityResult('confirmed'),
    configResponder: () => ({ enabled: false, checkoutPreflight: true }),
    async checkoutResponder() { checks++; return { code: 0, data: { verified: true } }; }
  };
  const first = page(trialEnvironment, false, 100, options);
  first.p.onLoad(); await first.p.refresh();
  assert.equal(first.p.data.checkoutPreflightEnabled, true);
  assert.equal(checks, 0);
  await first.p.verifyCheckout();
  const reentered = page(trialEnvironment, false, 100, options);
  reentered.p.onLoad(); await reentered.p.refresh();
  reentered.p.pay();
  assert.equal(checks, 2);
  assert.equal(reentered.p.data.checkoutMessage, '付款身份校验通过');
  assert.equal(reentered.p.data.identityMessage, '身份核对已完成');
  assert.equal(reentered.p.data.message, '收款未开启');
  assert.equal(reentered.modal(), undefined);
  assert.equal(reentered.recoveries(), 0);
});

test('closed payment page prepares an identity only after a click and copies only the reference', async () => {
  const window = identityWindow();
  const f = page(trialEnvironment, false, 100, { identityPreparation: window, identityResponder: () => identityResult() });
  f.p.onLoad();
  await f.p.refresh();
  assert.equal(f.p.data.message, '收款未开启');
  assert.equal(f.p.data.identityPreparationEnabled, true);
  assert.equal(f.identityRequests.length, 0);
  await f.p.prepareIdentity();
  assert.deepEqual(f.identityRequests, [{
    name: 'paymentIdentity', config: { env: STAGING },
    data: { action: 'prepareIdentity', sessionRef: window.sessionRef }
  }]);
  assert.equal(f.containerRequests.length, 0);
  assert.equal(f.p.data.identityPreparation.preparationRef, preparationRef);
  assert.equal(f.p.data.message, '收款未开启');
  f.p.copyPreparationRef();
  assert.equal(f.clipboard(), preparationRef);
  assert.equal(f.calls(), 0);
  assert.equal(f.recoveries(), 0);
  assert.equal(f.modal(), undefined);
});

test('reentry restores a saved preparation with an authenticated read while payment stays closed', async () => {
  const storage = new Map([[identityStorageKey, { preparationRef, sessionRef: 'setup-session-one' }]]);
  const f = page(trialEnvironment, false, 100, { storage, identityPreparation: identityWindow(), identityResponder: () => identityResult('confirmed') });
  f.p.onLoad();
  await f.p.refresh();
  assert.deepEqual(f.identityRequests, [{
    name: 'paymentIdentity', config: { env: STAGING },
    data: { action: 'readIdentity', preparationRef }
  }]);
  assert.equal(f.containerRequests.length, 0);
  assert.equal(f.p.data.identityPreparation.status, 'confirmed');
  assert.equal(f.p.data.identityMessage, '身份核对已完成');
  assert.equal(f.p.data.message, '收款未开启');
  assert.equal(f.calls(), 0);
  assert.equal(f.recoveries(), 0);
});

test('closing a setup window retains the saved reference and shows the expired result', async () => {
  const storage = new Map([[identityStorageKey, { preparationRef, sessionRef: 'setup-session-one' }]]);
  const f = page(trialEnvironment, false, 100, { storage, identityPreparation: { enabled: false }, identityResponder: () => identityResult('expired') });
  f.p.onLoad();
  await f.p.refresh();
  assert.equal(f.p.data.identityPreparationEnabled, false);
  assert.equal(f.p.data.identityPreparation.status, 'expired');
  assert.match(f.p.data.identityMessage, /已过期/);
  assert.equal(f.storage.get(identityStorageKey).preparationRef, preparationRef);
  await f.p.prepareIdentity();
  assert.equal(f.identityRequests.length, 1);
  assert.equal(f.p.data.message, '收款未开启');
});

test('a new setup session clears the old reference without silently submitting a new identity', async () => {
  const storage = new Map([[identityStorageKey, { preparationRef, sessionRef: 'setup-session-one' }]]);
  const f = page(trialEnvironment, false, 100, { storage, identityPreparation: { ...identityWindow(), sessionRef: 'setup-session-two' } });
  f.p.onLoad();
  await f.p.refresh();
  assert.equal(f.identityRequests.length, 0);
  assert.equal(f.storage.get(identityStorageKey), '');
  assert.equal(f.p.data.identityPreparation, null);
  assert.equal(f.p.data.identityPreparationEnabled, true);
});

test('repeated clicks share the busy guard and a lost response can be retried without a payment', async () => {
  let resolveRequest;
  const pending = new Promise(resolve => { resolveRequest = resolve; });
  const f = page(trialEnvironment, false, 100, { identityPreparation: identityWindow(), identityResponder: () => pending });
  f.p.onLoad();
  await f.p.refresh();
  const first = f.p.prepareIdentity();
  await f.p.prepareIdentity();
  assert.equal(f.identityRequests.length, 1);
  resolveRequest(identityResult());
  await first;
  assert.equal(f.p.data.busy, false);

  let attempts = 0;
  const retry = page(trialEnvironment, false, 100, { identityPreparation: identityWindow(), identityResponder() {
    attempts += 1;
    if (attempts === 1) throw new Error('internal credentials must never be displayed');
    return identityResult();
  } });
  retry.p.onLoad();
  await retry.p.refresh();
  await retry.p.prepareIdentity();
  assert.equal(retry.storage.has(identityStorageKey), false);
  assert.match(retry.p.data.identityMessage, /网络/);
  assert.doesNotMatch(retry.p.data.identityMessage, /credentials/);
  await retry.p.prepareIdentity();
  assert.equal(retry.p.data.identityPreparation.preparationRef, preparationRef);
  assert.equal(retry.p.data.message, '收款未开启');
  assert.equal(retry.calls(), 0);
  assert.equal(retry.recoveries(), 0);
});

test('an identity read failure clears stale confirmation and keeps payment closed', async () => {
  const storage = new Map([[identityStorageKey, { preparationRef, sessionRef: 'setup-session-one' }]]);
  const f = page(trialEnvironment, false, 100, { storage, identityPreparation: identityWindow(),
    identityResponder: () => ({ code: 'PAYMENT_IDENTITY_REQUIRED', msg: 'untrusted upstream detail' }) });
  f.p.onLoad();
  f.p.setData({ identityPreparation: identityRecord('confirmed') });
  await f.p.refresh();
  assert.equal(f.p.data.identityPreparation, null);
  assert.match(f.p.data.identityMessage, /身份未确认/);
  assert.doesNotMatch(f.p.data.identityMessage, /upstream detail/);
  assert.equal(f.p.data.message, '收款未开启');
  assert.equal(f.calls(), 0);
});

test('an identity read for a saved reference ignores a different response reference', async () => {
  const storage = new Map([[identityStorageKey, { preparationRef, sessionRef: 'setup-session-one' }]]);
  const f = page(trialEnvironment, false, 100, { storage, identityPreparation: identityWindow(),
    identityResponder: () => ({ code: 0, data: { ...identityRecord('confirmed'), preparationRef: 'I' + 'a'.repeat(28) } }) });
  f.p.onLoad();
  await f.p.refresh();
  assert.equal(f.p.data.identityPreparation, null);
  assert.match(f.p.data.identityMessage, /结果未确认/);
  assert.equal(f.storage.get(identityStorageKey).preparationRef, preparationRef);
  assert.equal(f.p.data.message, '收款未开启');
  assert.equal(f.calls(), 0);
});

test('a timed-out identity request ignores a late response and releases the page for a manual retry', async () => {
  let timeout, complete;
  let cleared = false;
  const pending = new Promise(resolve => { complete = resolve; });
  const f = page(trialEnvironment, false, 100, {
    identityPreparation: identityWindow(),
    identityResponder: () => pending,
    setTimeout(callback, timeoutMs) { assert.equal(timeoutMs, 15000); timeout = callback; return 17; },
    clearTimeout(timer) { assert.equal(timer, 17); cleared = true; }
  });
  f.p.onLoad();
  await f.p.refresh();
  const preparing = f.p.prepareIdentity();
  assert.equal(f.p.data.busy, true);
  timeout();
  await preparing;
  complete(identityResult());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(cleared, true);
  assert.equal(f.p.data.busy, false);
  assert.match(f.p.data.identityMessage, /检查网络后重试/);
  assert.equal(f.p.data.identityPreparation, null);
  assert.equal(f.storage.has(identityStorageKey), false);
  assert.equal(f.p.data.message, '收款未开启');
  assert.equal(f.calls(), 0);
});

test('an older identity function that only returns tokens cannot enroll identity or trigger a fallback', async () => {
  const f = page(trialEnvironment, false, 100, { identityPreparation: identityWindow(),
    identityResponder: () => ({ code: 0, data: { token: 'unexpected-token', expiresAt: Date.now() + 300000 } }) });
  f.p.onLoad();
  await f.p.refresh();
  await f.p.prepareIdentity();
  assert.match(f.p.data.identityMessage, /结果未确认/);
  assert.equal(f.storage.has(identityStorageKey), false);
  assert.equal(f.containerRequests.length, 0);
  assert.equal(f.p.data.message, '收款未开启');
  assert.equal(f.calls(), 0);
});

test('unavailable local storage still shows the generated reference and preserves closed payment state', async () => {
  const f = page(trialEnvironment, false, 100, { identityPreparation: identityWindow(), storageUnavailable: true,
    identityResponder: () => identityResult() });
  f.p.onLoad();
  await f.p.refresh();
  await f.p.prepareIdentity();
  assert.equal(f.p.data.identityPreparation.preparationRef, preparationRef);
  assert.match(f.p.data.identityMessage, /复制保存/);
  assert.equal(f.p.data.message, '收款未开启');
  assert.equal(f.p.data.busy, false);
  assert.equal(f.calls(), 0);
});

test('a failed configuration refresh removes stale confirmation and retains the local reference for retry', async () => {
  let offline = false;
  const storage = new Map([[identityStorageKey, { preparationRef, sessionRef: 'setup-session-one' }]]);
  const f = page(trialEnvironment, false, 100, { storage,
    configResponder() {
      if (offline) throw new Error('验收状态暂不可用');
      return { enabled: false, identityPreparation: identityWindow() };
    },
    identityResponder: () => identityResult('confirmed') });
  f.p.onLoad();
  await f.p.refresh();
  assert.equal(f.p.data.identityPreparation.status, 'confirmed');
  offline = true;
  await f.p.refresh();
  assert.equal(f.p.data.identityPreparation, null);
  assert.equal(f.p.data.identityPreparationEnabled, false);
  assert.equal(f.p.data.enabled, false);
  assert.match(f.p.data.identityMessage, /本次未确认/);
  assert.equal(f.identityRequests.length, 1);
  assert.equal(f.storage.get(identityStorageKey).preparationRef, preparationRef);
  assert.equal(f.p.identityReference.preparationRef, preparationRef);
  offline = false;
  await f.p.refresh();
  assert.equal(f.p.data.identityPreparation.status, 'confirmed');
  assert.equal(f.identityRequests.length, 2);
  assert.equal(f.calls(), 0);
  assert.equal(f.recoveries(), 0);
});

test('malformed stored references are ignored and malformed preparation responses are never persisted', async () => {
  for (const invalid of ['other-reference', 'I' + 'A'.repeat(28), 'I' + 'a'.repeat(27), 'I' + 'a'.repeat(29), '../other-record']) {
    const storage = new Map([[identityStorageKey, { preparationRef: invalid, sessionRef: 'setup-session-one' }]]);
    const restore = page(trialEnvironment, false, 100, { storage, identityPreparation: identityWindow() });
    restore.p.onLoad();
    await restore.p.refresh();
    assert.equal(restore.p.identityReference, undefined);
    assert.equal(restore.identityRequests.length, 0);
    assert.equal(restore.p.data.identityPreparation, null);

    const submit = page(trialEnvironment, false, 100, { identityPreparation: identityWindow(),
      identityResponder: () => ({ code: 0, data: { ...identityRecord(), preparationRef: invalid } }) });
    submit.p.onLoad();
    await submit.p.refresh();
    await submit.p.prepareIdentity();
    assert.equal(submit.p.data.identityPreparation, null);
    assert.equal(submit.storage.has(identityStorageKey), false);
    assert.match(submit.p.data.identityMessage, /结果未确认/);
    assert.equal(submit.p.data.message, '收款未开启');
    assert.equal(submit.calls(), 0);
  }
});
