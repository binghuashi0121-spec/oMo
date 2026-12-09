const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loginWithWechatPhone, readWechatPhaseOne } = require('../cloudfunctions/loginWithPhone/wechatPhoneLogin');

const context = { APPID: 'wx5a2a75a6b09155e7', ENV: 'omo-new-staging-d8fzvpuu8a129872', OPENID: 'fixture_new_user' };
const env = { OMO_WECHAT_PHONE_ENABLED: 'true' };

function fixture() {
  const tables = {
    User: new Map(), Session: new Map(),
    omo_phase1_smoke: new Map([['6a4a64720000000000000001', { name: 'synthetic', purpose: 'phase1-login-acceptance' }]])
  };
  const db = {
    collection: name => ({ doc: id => ({
      get: async () => ({ data: tables[name].get(id) || null }),
      set: async ({ data }) => tables[name].set(id, data),
      update: async ({ data }) => tables[name].set(id, { ...tables[name].get(id), ...data })
    }) }),
    runTransaction: async fn => fn(db)
  };
  const codes = new Set();
  let redemptions = 0;
  const redeemPhoneCode = async code => {
    redemptions++;
    if (codes.has(code)) return { errCode: 40163 };
    codes.add(code);
    return { errcode: 0, phone_info: { purePhoneNumber: '13800000000', countryCode: 86, watermark: { appid: context.APPID } } };
  };
  const login = (code, overrides) => loginWithWechatPhone({ db, env, context, redeemPhoneCode, code, ...overrides });
  const read = (token, identity = context) => readWechatPhaseOne({ db, context: identity, token });
  return { login, read, tables, get redemptions() { return redemptions; } };
}

test('a valid WeChat authorization creates one account and a replaceable, protected session', async () => {
  const setup = fixture();
  const first = await setup.login('first-authorisation');
  assert.equal(first.code, 0);
  assert.ok(first.data.token.startsWith('session_'));
  assert.equal(first.data.userInfo.phone, undefined);
  const [stored] = setup.tables.Session.values();
  assert.equal(stored.token, undefined);
  assert.notEqual(stored.tokenHash, first.data.token);
  assert.equal((await setup.read(first.data.token)).code, 0);
  assert.equal((await setup.read(first.data.token, { ...context, OPENID: 'fixture_other_user' })).code, 401);
  assert.equal((await setup.login('first-authorisation')).code, 401);
  const second = await setup.login('second-authorisation');
  assert.equal(second.data.userInfo._id, first.data.userInfo._id);
  assert.equal(setup.tables.User.size, 1);
  assert.equal((await setup.read(first.data.token)).code, 401);
  assert.equal((await setup.read(second.data.token)).code, 0);
});

test('other application contexts and a disabled deployment cannot spend a phone-code exchange', async () => {
  const setup = fixture();
  assert.equal((await setup.login('valid-format', { context: { ...context, ENV: 'legacy' } })).code, 401);
  assert.equal((await setup.login('valid-format', { env: {} })).code, 503);
  assert.equal(setup.redemptions, 0);
  assert.equal(setup.tables.User.size, 0);
  const forged = await setup.login('forged-watermark', { redeemPhoneCode: async () => ({
    errCode: 0, phoneInfo: { purePhoneNumber: '13800000000', countryCode: 86, watermark: { appid: 'wx-other' } }
  }) });
  assert.equal(forged.code, 422);
  assert.equal(setup.tables.Session.size, 0);
});
