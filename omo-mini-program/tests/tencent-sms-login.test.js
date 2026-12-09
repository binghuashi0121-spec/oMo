const test = require('node:test');
const assert = require('node:assert/strict');

const { sendTencentCode } = require('../cloudfunctions/sendSms/tencentSms');
const {
  loginWithTencentCode,
  readPhaseOneLoginSmoke
} = require('../cloudfunctions/loginWithPhone/tencentPhoneLogin');

const context = {
  ENV: 'omo-new-staging-d8fzvpuu8a129872',
  APPID: 'wx5a2a75a6b09155e7',
  OPENID: 'synthetic-openid'
};
const phone = '13900000000';
const env = {
  TENCENT_SMS_TEMPLATE_ID: '100001',
  TENCENT_SMS_SDK_APP_ID: '1400000000',
  TENCENT_SMS_SIGN_NAME: '测试签名',
  TENCENT_SMS_SECRET_ID: 'synthetic-id',
  TENCENT_SMS_SECRET_KEY: 'synthetic-key',
  SMS_CODE_HMAC_KEY: 'synthetic-hmac-key-only-for-local-tests',
  SMS_TEST_PHONE: phone
};

function memoryDb() {
  let tables = new Map();
  let queue = Promise.resolve();
  let nextId = 0;
  function getTable(source, name) {
    if (!source.has(name)) source.set(name, new Map());
    return source.get(name);
  }
  return {
    records(name) {
      return getTable(tables, name);
    },
    collection(name) {
      const table = getTable(tables, name);
      return {
        doc(id) {
          return {
            async get() {
              return { data: structuredClone(table.get(id) ?? null) };
            }
          };
        },
        where(criteria) {
          return {
            limit(count) {
              return {
                async get() {
                  const matches = [...table.values()].filter((row) =>
                    Object.entries(criteria).every(([key, value]) => row[key] === value)
                  );
                  return { data: structuredClone(matches.slice(0, count)) };
                }
              };
            }
          };
        }
      };
    },
    runTransaction(callback) {
      const work = queue.then(async () => {
        const draft = structuredClone(tables);
        const result = await callback({
          collection(name) {
            const table = getTable(draft, name);
            return {
              doc(id) {
                return {
                  async get() {
                    return { data: structuredClone(table.get(id) ?? null) };
                  },
                  async set({ data }) {
                    table.set(id, { ...structuredClone(data), _id: id });
                  },
                  async update({ data }) {
                    if (!table.has(id)) throw new Error('document not exist');
                    Object.assign(table.get(id), structuredClone(data));
                  },
                  async remove() {
                    table.delete(id);
                  }
                };
              },
              async add({ data }) {
                const id = 'mock-' + ++nextId;
                table.set(id, { ...structuredClone(data), _id: id });
                return { _id: id };
              }
            };
          }
        });
        tables = draft;
        return result;
      });
      queue = work.catch(() => {});
      return work;
    }
  };
}

function fixture(status = (params) => [{ Code: 'Ok', PhoneNumber: params.PhoneNumberSet[0] }]) {
  const db = memoryDb();
  const requests = [];
  const clientFactory = () => ({
    async SendSms(params) {
      requests.push(params);
      return { SendStatusSet: await status(params) };
    }
  });
  return {
    db,
    requests,
    send(overrides) {
      return sendTencentCode({ db, context, phone, env, clientFactory, ...overrides });
    },
    login(overrides) {
      const code = requests.at(-1)?.TemplateParamSet[0] ?? '123456';
      return loginWithTencentCode({ db, context, phone, code, env, ...overrides });
    },
    challenge() {
      return [...db.records('SmsCode').values()].find((row) => row.requestId);
    }
  };
}

test('sends one exact verification template and returns only success after Tencent accepts it', async () => {
  const f = fixture();
  const result = await f.send();
  assert.deepEqual(result, { code: 0, msg: '验证码发送成功' });
  assert.equal(f.requests.length, 1);
  const request = f.requests[0];
  assert.deepEqual(request.PhoneNumberSet, ['+86' + phone]);
  assert.equal(request.SmsSdkAppId, env.TENCENT_SMS_SDK_APP_ID);
  assert.equal(request.SignName, env.TENCENT_SMS_SIGN_NAME);
  assert.equal(request.TemplateId, env.TENCENT_SMS_TEMPLATE_ID);
  assert.deepEqual(request.TemplateParamSet.map((value) => /^\d{6}$/.test(value)), [true]);
  assert.equal(f.challenge().state, 'sent');
  assert.equal(Object.hasOwn(f.challenge(), 'code'), false);
  assert.match(f.challenge().codeHash, /^[a-f0-9]{64}$/);
});

test('reserves a send atomically and cools down both the phone and the WeChat sender', async () => {
  const f = fixture();
  const results = await Promise.all([f.send(), f.send()]);
  assert.deepEqual(results.map(({ code }) => code).sort((a, b) => a - b), [0, 429]);
  const otherTestPhone = '13900000001';
  assert.equal((await f.send({ phone: otherTestPhone, env: { ...env, SMS_TEST_PHONE: otherTestPhone } })).code, 429);
  assert.equal((await f.send({ context: { ...context, OPENID: 'different-openid' } })).code, 429);
  assert.equal(f.requests.length, 1);
});

test('rejects missing configuration, the wrong target identity, and a phone outside the test allowlist', async () => {
  const f = fixture();
  assert.equal((await f.send({ env: {} })).code, 503);
  for (const testPhone of [undefined, 'invalid']) {
    assert.equal((await f.send({ env: { ...env, SMS_TEST_PHONE: testPhone } })).code, 503);
  }
  assert.equal((await f.send({ context: { ...context, APPID: 'wrong-appid' } })).code, 401);
  assert.equal((await f.send({ env: { ...env, SMS_TEST_PHONE: '13900000001' } })).code, 403);
  assert.equal(f.requests.length, 0);
  assert.equal(f.db.records('SmsCode').size, 0);
  assert.equal((await f.send()).code, 0);
  for (const testPhone of [undefined, 'invalid']) {
    assert.equal((await f.login({ env: { ...env, SMS_TEST_PHONE: testPhone } })).code, 503);
  }
  assert.equal((await f.login({ env: { ...env, SMS_TEST_PHONE: '13900000001' } })).code, 403);
  assert.equal(f.db.records('Session').size, 0);
  assert.equal((await f.login()).code, 0);
});

test('a provider rejection, wrong recipient or ambiguous result never activates the verification code', async () => {
  const statuses = [
    () => [{ Code: 'Failed', PhoneNumber: '+86' + phone }],
    () => [{ Code: 'Ok', PhoneNumber: '+8613900000001' }],
    () => []
  ];
  for (const status of statuses) {
    const f = fixture(status);
    assert.equal((await f.send()).code, 502);
    assert.notEqual((await f.login()).code, 0);
    assert.notEqual(f.challenge().state, 'sent');
    assert.equal(f.db.records('Session').size, 0);
  }
});

test('login rejects another WeChat identity, a wrong code and an expired code', async () => {
  const f = fixture();
  assert.equal((await f.send()).code, 0);
  const [code] = f.requests[0].TemplateParamSet;
  const wrongCode = (code[0] === '0' ? '1' : '0') + code.slice(1);
  assert.notEqual((await f.login({ context: { ...context, OPENID: 'wrong-openid' } })).code, 0);
  assert.notEqual((await f.login({ code: wrongCode })).code, 0);
  f.challenge().expiresAt = Date.now() - 1;
  assert.notEqual((await f.login()).code, 0);
  assert.equal(f.db.records('User').size, 0);
  assert.equal(f.db.records('Session').size, 0);
});

test('concurrent login consumes the code once, creates a session, and reuses the account on a fresh verification', async () => {
  const f = fixture();
  assert.equal((await f.send()).code, 0);
  const attempts = await Promise.all([f.login(), f.login()]);
  const successful = attempts.filter(({ code }) => code === 0);
  assert.equal(successful.length, 1);
  const initial = successful[0].data;
  assert.equal(typeof initial.token, 'string');
  assert.ok(initial.token.length >= 32);
  assert.ok(initial.userInfo._id);
  assert.equal(initial.userInfo.phone, phone);
  assert.equal(f.db.records('User').size, 1);
  assert.equal(f.db.records('Session').size, 1);
  assert.notEqual((await f.login()).code, 0);

  for (const row of f.db.records('SmsCode').values()) row.nextSendAt = 0;
  assert.equal((await f.send()).code, 0);
  const next = await f.login();
  assert.equal(next.code, 0);
  assert.equal(next.data.userInfo._id, initial.userInfo._id);
  assert.notEqual(next.data.token, initial.token);
  assert.equal(f.db.records('User').size, 1);
});

const smokeDocumentId = '6a4a64720000000000000001';
const smokePurpose = 'phase1-login-acceptance';

async function smokeFixture() {
  const f = fixture();
  assert.equal((await f.send()).code, 0);
  const result = await f.login();
  assert.equal(result.code, 0);
  f.db.records('omo_phase1_smoke').set(smokeDocumentId, {
    name: '新库登录验收景区',
    purpose: smokePurpose,
    internal: 'synthetic private field'
  });
  return { db: f.db, context, token: result.data.token };
}

test('a live session reads only the designated acceptance record and its public projection', async () => {
  const loggedIn = await smokeFixture();
  const otherDocumentId = '6a4a64720000000000000002';
  loggedIn.db.records('omo_phase1_smoke').set(otherDocumentId, {
    name: '另一条记录',
    purpose: smokePurpose
  });
  assert.deepEqual(await readPhaseOneLoginSmoke({ ...loggedIn, documentId: otherDocumentId }), {
    code: 0,
    msg: '读取成功',
    data: { name: '新库登录验收景区', purpose: smokePurpose }
  });
  loggedIn.db.records('omo_phase1_smoke').get(smokeDocumentId).purpose = 'other-purpose';
  assert.notEqual((await readPhaseOneLoginSmoke(loggedIn)).code, 0);
});

test('rejects missing, wrong and expired session tokens and an otherwise trusted different OpenID', async () => {
  const loggedIn = await smokeFixture();
  assert.notEqual((await readPhaseOneLoginSmoke({ ...loggedIn, token: undefined })).code, 0);
  assert.notEqual((await readPhaseOneLoginSmoke({ ...loggedIn, token: 'invalid-token' })).code, 0);
  const otherContext = { ...context, OPENID: 'other-openid' };
  assert.notEqual((await readPhaseOneLoginSmoke({ ...loggedIn, context: otherContext })).code, 0);
  const session = [...loggedIn.db.records('Session').values()][0];
  session.expireTime = new Date(Date.now() - 1);
  assert.notEqual((await readPhaseOneLoginSmoke(loggedIn)).code, 0);
});
