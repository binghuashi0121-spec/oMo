'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const acceptanceCollections = Object.freeze([
  'payment_orders', 'payment_refunds', 'payment_customer_locks',
  'payment_transactions', 'payment_acceptance_campaigns'
]);
const allowed = new Set(acceptanceCollections);
const scopedDatabases = new WeakSet();

function assertCollection(name) {
  if (!allowed.has(name)) throw new Error('PAYMENT_DATABASE_COLLECTION_DENIED');
}

// This is an application guard against accidental vehicle/trip access. CAM grants
// database operations at environment level, not at collection level.
function restrictPaymentDatabase(db) {
  if (scopedDatabases.has(db)) return db;
  const scoped = Object.freeze({
    command: db.command,
    collection(name) { assertCollection(name); return db.collection(name); },
    runTransaction(callback) {
      return db.runTransaction(transaction => {
        if (typeof transaction.collection === 'function') {
          return callback(Object.freeze({
            collection(name) { assertCollection(name); return transaction.collection(name); }
          }));
        }
        // Legacy SDK adapters use transaction.get/set/update(documentRef).
        const guarded = {};
        for (const method of ['get', 'set', 'update']) {
          guarded[method] = (reference, ...args) => {
            assertCollection(reference?._coll);
            return transaction[method](reference, ...args);
          };
        }
        return callback(Object.freeze(guarded));
      });
    }
  });
  scopedDatabases.add(scoped);
  return scoped;
}

function parseCredentials(bytes) {
  const values = JSON.parse(bytes.toString('utf8'));
  if (!values || Array.isArray(values) || typeof values !== 'object' ||
      Object.keys(values).some(key => !['secretId', 'secretKey', 'token'].includes(key))) throw new Error();
  const valid = value => typeof value === 'string' && value.length > 0 && value.length <= 8192 && /^[\x21-\x7e]+$/.test(value);
  if (!valid(values.secretId) || !valid(values.secretKey) ||
      (values.token !== undefined && !valid(values.token))) throw new Error();
  return { secretId: values.secretId, secretKey: values.secretKey,
    ...(values.token ? { sessionToken: values.token } : {}) };
}

function readCredentials(file) {
  const parent = fs.lstatSync(path.dirname(file));
  if (!parent.isDirectory() || (parent.mode & 0o777) !== 0o700 || parent.uid !== process.getuid()) throw new Error();
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const stat = fs.fstatSync(descriptor);
    if (!stat.isFile() || (stat.mode & 0o777) !== 0o600 || stat.uid !== process.getuid() || stat.size > 24000) throw new Error();
    return parseCredentials(fs.readFileSync(descriptor));
  } finally { fs.closeSync(descriptor); }
}

function prepareDatabaseCredentials(env = process.env) {
  const encoded = env.PAYMENT_DATABASE_CREDENTIALS_B64;
  const existing = env.PAYMENT_DATABASE_CREDENTIALS_PATH;
  let directory;
  const cleanup = () => { if (directory) fs.rmSync(directory, { recursive: true, force: true }); };
  if (!encoded && !existing) return { options: undefined, cleanup };
  try {
    if ((encoded && existing) || env.CLOUDBASE_APIKEY) throw new Error();
    let filePath = existing;
    if (encoded) {
      if (typeof encoded !== 'string' || encoded.length > 32000) throw new Error();
      const bytes = Buffer.from(encoded, 'base64');
      if (!bytes.length || bytes.toString('base64') !== encoded) throw new Error();
      parseCredentials(bytes);
      directory = fs.mkdtempSync(path.join(os.tmpdir(), 'omo-payment-database-'));
      fs.chmodSync(directory, 0o700);
      filePath = path.join(directory, 'credentials.json');
      fs.writeFileSync(filePath, bytes, { mode: 0o600, flag: 'wx' });
    }
    if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) throw new Error();
    return { options: readCredentials(filePath), filePath, cleanup };
  } catch {
    cleanup();
    throw new Error('PAYMENT_DATABASE_CREDENTIAL_CONFIGURATION_INVALID');
  }
}

module.exports = { acceptanceCollections, prepareDatabaseCredentials, restrictPaymentDatabase };
