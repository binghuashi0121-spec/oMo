'use strict';

const assert = require('node:assert/strict');
const shared = require('../phase-one-simulation/simulation');
const pricing = require('../../../omo-mqtt-bridge/tripPricing');
const { buildRun, fixedIds, APP_ID, VEHICLE, AREA } = require('./ride');
const { createHash } = require('node:crypto');
const run = buildRun(shared, pricing);
const ids = fixedIds(shared);

function fixture() {
  const now = Date.parse('2026-12-11T12:00:00Z');
  const context = { APPID: APP_ID, ENV: 'omo-new-staging-d8fzvpuu8a129872', OPENID: 'simulation_user_01' };
  const token = 'session_' + 'd'.repeat(64);
  const owner = shared.accountContext(context, token);
  const tables = new Map();
  const k = (name, id) => name + '/' + id;
  const seed = (name, doc) => tables.set(k(name, doc._id), structuredClone(doc));
  seed('User', { _id: owner.userId, appId: APP_ID, openid: owner.openid, status: 'active' });
  seed('Session', { _id: owner.userId, userId: owner.userId, appId: APP_ID, authSource: 'wechat_phone',
    openid: owner.openid, tokenHash: createHash('sha256').update(token).digest('hex'), expireTime: new Date(now + 86400000) });
  seed('scenic_areas', { _id: AREA, status: 'active', isDemo: true });
  seed('vehicles', { _id: VEHICLE, ugvID: VEHICLE, scenicAreaId: AREA, isDemo: true,
    simulation: true, status: 'available', activeOrderId: null, model: '模拟车' });
  let failUpdate = '';
  let prior = Promise.resolve();
  const db = { runTransaction(fn) {
    const tx = prior.then(async () => {
      const work = structuredClone(tables);
      const collection = name => ({
        async add({ data }) {
          const key = k(name, data._id);
          assert.equal(work.has(key), false);
          work.set(key, structuredClone(data));
          return { _id: data._id };
        },
        doc(id) {
          const key = k(name, id);
          return {
            async get() { return { data: work.has(key) ? [structuredClone(work.get(key))] : [] }; },
            async update({ data }) {
              if (failUpdate === name) { failUpdate = ''; throw Error('rollback probe'); }
              assert(work.has(key));
              work.set(key, { ...work.get(key), ...structuredClone(data) });
              return { stats: { updated: 1 } };
            }
          };
        }
      });
      const result = await fn({ collection });
      tables.clear(); for (const row of work) tables.set(...row);
      return result;
    });
    prior = tx.catch(() => {});
    return tx;
  } };
  const env = { SCAN_RIDE_TESTER_ID: owner.userId, SCAN_RIDE_CREATE_ENABLED: 'true',
    SCAN_RIDE_CREATE_UNTIL: new Date(now+86400000).toISOString() };
  const call = (path, data = {}, overrides = {}) => run({ db, context, event: { token, path, data }, env, clock: () => now, ...overrides });
  const start = async () => { assert.equal((await call('/trip/unlock', { ugvID: VEHICLE })).code, 0);
    assert.equal((await call('/trip/start',{tripId:ids.orderId})).code, 0); };
  const park = (action, operationId) => call('/trip/runtime', { runtimeId: ids.runtimeId, parkingAction: action, operationId });
  return { tables, call, env, context, token, now, k, start, park, failNext: name => { failUpdate=name; } };
}

module.exports = { fixture };
