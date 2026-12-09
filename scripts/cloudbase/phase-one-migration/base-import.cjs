'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const { join } = require('node:path');
const { COLLECTIONS, digest, parseEjson } = require('./history-snapshot.cjs');
const { SOURCE_ENV, TARGET_ENV, TARGET_APP_ID, REGION } = require('./migration-environments.cjs');

const bridgeRequire = createRequire(require.resolve('../../../omo-mqtt-bridge/package.json'));
const { EJSON } = bridgeRequire('bson');
const BASE_COLLECTIONS = ['scenic_areas', 'vehicles'];
const read = (folder, file) => parseEjson(readFileSync(join(folder, file), 'utf8'));
const countTests = records => records.filter(row => row.isDemo === true || row.simulation === true).length;

function loadArchive(folder) {
  const { manifest, documents } = read(folder, '旧库首批归档.json');
  const summary = read(folder, '导出核对摘要.json');
  const historicalOrders = read(folder, '历史订单只读数据.json');
  assert.equal(manifest.sourceEnvId, SOURCE_ENV);
  assert.equal(manifest.selectedDigest, summary.selectedDigest);
  assert.equal(digest(documents), manifest.selectedDigest, 'archive checksum does not match export');
  assert.equal(manifest.cutoff, summary.cutoffUtc, 'export cutoff does not match');
  assert(Array.isArray(historicalOrders) && historicalOrders.length === 0 &&
    manifest.historicalOrdersCount === 0 && summary.historicalOrdersCount === 0, 'this batch expects no historical orders');
  assert.equal(digest(historicalOrders), manifest.historicalOrdersDigest);
  assert(Object.keys(documents).length === COLLECTIONS.length && COLLECTIONS.every(name => {
    const records = documents[name];
    return Array.isArray(records) && records.length === manifest.collectionCounts[name] &&
      records.length === summary.collectionCounts[name] && (BASE_COLLECTIONS.includes(name) || !records.length);
  }), 'unexpected collections or record counts');

  const batch = Object.fromEntries(BASE_COLLECTIONS.map(name => [name, documents[name].map(row => EJSON.deserialize(row))]));
  for (const name of BASE_COLLECTIONS) {
    const ids = batch[name].map(row => row._id);
    assert(ids.every(value => typeof value === 'string' && value.length > 0) && new Set(ids).size === ids.length,
      `missing or duplicate fixed identifier in ${name}`);
    assert.equal(countTests(batch[name]), summary.baseDemoCounts[name], `test markers changed in ${name}`);
  }
  const scenicIds = new Set(batch.scenic_areas.map(row => row.id || row._id));
  assert.equal(scenicIds.size, batch.scenic_areas.length, 'duplicate scenic area identifiers');
  assert(batch.vehicles.every(row => scenicIds.has(row.scenicAreaId)), 'vehicle references a missing scenic area');
  assert(!scenicIds.has('oumo-phase1-simulation') && batch.vehicles.every(row =>
    row._id !== 'OMO_SIM_PHASE1_0001' && row.ugvID !== 'OMO_SIM_PHASE1_0001'), 'archive conflicts with new simulation identifiers');
  return { batch, cutoff: manifest.cutoff, historicalOrders: historicalOrders.length };
}

function consistent(actual, expected, name) {
  const { _openid, _createTime, _updateTime, ...fields } = actual;
  if (name === 'scenic_areas' && fields.routeGeoJson) {
    // CloudBase wraps GeoJSON geometries on reads. Use their JSON form when comparing the archive.
    fields.routeGeoJson = JSON.parse(JSON.stringify(fields.routeGeoJson));
  }
  assert(digest(EJSON.serialize(fields)) === digest(EJSON.serialize(expected)), `fixed identifier conflict in ${name}`);
}

async function lookup(db, name, id) {
  const { data } = await db.collection(name).where({ _id: id }).limit(1).get();
  return data[0] ?? null;
}

async function reconcile(db, batch, apply = false) {
  assert.equal(db.config?.env, TARGET_ENV, 'database target is not the company staging environment');
  const pending = Object.fromEntries(BASE_COLLECTIONS.map(name => [name, []]));
  for (const name of BASE_COLLECTIONS) {
    for (const row of batch[name]) {
      const actual = await lookup(db, name, row._id);
      if (actual) consistent(actual, row, name);
      else pending[name].push(row);
    }
  }
  if (apply) {
    for (const name of BASE_COLLECTIONS) {
      for (const row of pending[name]) {
        try { await db.collection(name).add(row); }
        catch (error) {
          // Reconcile a concurrent or ambiguous insert before considering it failed.
          const actual = await lookup(db, name, row._id);
          if (!actual) throw error;
          consistent(actual, row, name);
        }
      }
    }
    const rerun = await reconcile(db, batch);
    assert(Object.values(rerun).every(result => result.pending === 0), 'target readback incomplete');
  }
  return Object.fromEntries(BASE_COLLECTIONS.map(name => [name, {
    unchanged: batch[name].length - pending[name].length,
    ...(apply ? { verifiedAfterWrite: batch[name].length } : { pending: pending[name].length })
  }]));
}

async function requireDeviceSession(db) {
  const { data: sessions } = await db.collection('Session').where({ authSource: 'wechat_phone' }).limit(20).get();
  const now = Date.now();
  const active = sessions.some(session => session.appId === TARGET_APP_ID &&
    /^[a-f0-9]{64}$/.test(session.tokenHash || '') && new Date(session.expireTime).getTime() > now);
  const { data: samples } = await db.collection('omo_phase1_smoke')
    .where({ purpose: 'phase1-login-acceptance' }).limit(2).get();
  assert(active && samples.length === 1 && typeof samples[0].name === 'string',
    'new AppID device login and a unique target sample are required before import');
}

function companyCredential() {
  const filename = process.env.OMO_PHASE1_AUTH_FILE;
  assert(filename, 'set OMO_PHASE1_AUTH_FILE to the company CloudBase CLI authentication file');
  const { credential } = parseEjson(readFileSync(filename, 'utf8'));
  const expiry = Number(credential?.tmpExpired);
  const expiresAt = expiry > 1e12 ? expiry : expiry * 1000;
  assert(credential?.tmpSecretId && credential?.tmpSecretKey && credential?.tmpToken && expiresAt > Date.now(),
    'company CloudBase CLI authorization is missing or has expired');
  return credential;
}

async function main() {
  const [folder, mode = '--offline', ...rest] = process.argv.slice(2);
  assert(folder && !rest.length && ['--offline', '--target-dry-run', '--apply'].includes(mode),
    'usage: node base-import.cjs <archive-folder> [--offline | --target-dry-run | --apply]');
  const { batch, cutoff, historicalOrders } = loadArchive(folder);
  const checked = Object.fromEntries(BASE_COLLECTIONS.map(name => [name, { count: batch[name].length, tests: countTests(batch[name]) }]));
  if (mode === '--offline') return console.log(JSON.stringify({ mode, checked, cutoff, historicalOrders }));

  const auth = companyCredential();
  const cloudbase = bridgeRequire('@cloudbase/node-sdk');
  const db = cloudbase.init({ env: TARGET_ENV, region: REGION, secretId: auth.tmpSecretId, secretKey: auth.tmpSecretKey,
    sessionToken: auth.tmpToken, timeout: 9000 }).database();
  if (mode === '--apply') await requireDeviceSession(db);
  const result = await reconcile(db, batch, mode === '--apply');
  console.log(JSON.stringify({ mode, target: TARGET_ENV, checked, historicalOrders, result }));
}

module.exports = { loadArchive, reconcile };
if (require.main === module) main().catch(error => {
  console.error(error instanceof SyntaxError ? 'invalid JSON in export' : error.message.replace(/https?:\S+|\bAKID\S+|\beyJ\S+/g, '[redacted]'));
  process.exitCode = 1;
});
