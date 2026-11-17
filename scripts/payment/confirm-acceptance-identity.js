'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomBytes, createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { STAGING_ENV, reference } = require('../../omo-mqtt-bridge/paymentAcceptance');
const { runTransaction } = require('../../omo-mqtt-bridge/transactionDb');
const { prepareDatabaseCredentials, restrictPaymentDatabase } = require('../../deploy/payment/internal-service/runtime-database');

const APP_ID = 'wx6443442c17eb3220';
const KIND = 'acceptance_identity_preparation';
const COLLECTION = 'payment_customer_locks';
const recordFrom = result => Array.isArray(result?.data) ? result.data[0] || null : result?.data || null;

function validateInput(input, env) {
  if (input.target !== 'staging' || env.TCB_ENV !== STAGING_ENV ||
      !/^I[a-f0-9]{28}$/.test(input.preparationRef || '')) {
    throw new Error('Explicit staging target and valid identity preparation reference required');
  }
  if (input.apply && (input.confirmPayerIdentity !== true ||
      !reference(input.operatorRef) || !reference(input.evidenceRef))) {
    throw new Error('Payer identity confirmation, operator and evidence references required');
  }
}

function validateRecord(record, preparationRef, now) {
  if (!record || record.kind !== KIND || record.preparationRef !== preparationRef ||
      record.envId !== STAGING_ENV || record.appId !== APP_ID ||
      !/^[A-Za-z0-9_-]{8,128}$/.test(record.openid || '') || !reference(record.sessionRef) ||
      !['pending', 'confirmed'].includes(record.status) || !Number.isFinite(Date.parse(record.expiresAt))) {
    throw new Error('Identity preparation record is invalid');
  }
  const expected = 'I' + createHash('sha256')
    .update(`${STAGING_ENV}:${record.sessionRef}:${record.openid}`).digest('hex').slice(0, 28);
  if (preparationRef !== expected) throw new Error('Identity preparation reference does not match its record');
  if (record.status === 'pending' && Date.parse(record.expiresAt) <= now) {
    throw new Error('Identity preparation has expired');
  }
  if (record.status === 'confirmed' && (record.confirmedAt == null || !Number.isFinite(new Date(record.confirmedAt).getTime()) ||
      !reference(record.operatorRef) || !reference(record.evidenceRef))) {
    throw new Error('Identity confirmation evidence is incomplete');
  }
}

function candidateFor(record) {
  return {
    target: 'staging', envId: STAGING_ENV, appId: APP_ID,
    preparationRef: record.preparationRef, operatorRef: record.operatorRef,
    evidenceRef: record.evidenceRef, confirmedAt: new Date(record.confirmedAt).toISOString(),
    PAYMENT_ACCEPTANCE_OPENIDS: record.openid
  };
}

function inspectOutput(output, candidate) {
  if (typeof output !== 'string' || !path.isAbsolute(output)) throw new Error('An absolute candidate output path is required');
  const parent = fs.lstatSync(path.dirname(output));
  if (!parent.isDirectory() || parent.isSymbolicLink() || parent.uid !== process.getuid() ||
      (parent.mode & 0o777) !== 0o700) throw new Error('Candidate directory must be owner-only');
  let descriptor;
  try {
    descriptor = fs.openSync(output, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const stat = fs.fstatSync(descriptor);
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o777) !== 0o600 || stat.size > 16384 ||
        !isDeepStrictEqual(JSON.parse(fs.readFileSync(descriptor, 'utf8')), candidate)) {
      throw new Error('Existing candidate output cannot be replaced');
    }
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

function writeCandidate(output, candidate) {
  if (inspectOutput(output, candidate)) return;
  const temporary = path.join(path.dirname(output), '.identity-candidate-' + randomBytes(12).toString('hex'));
  try {
    fs.writeFileSync(temporary, JSON.stringify(candidate, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    try { fs.linkSync(temporary, output); }
    catch (error) {
      if (error.code !== 'EEXIST' || !inspectOutput(output, candidate)) throw error;
    }
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

async function confirmIdentity(input, { env = process.env, db, cloudbase, now = Date.now } = {}) {
  validateInput(input, env);
  let credentials;
  try {
    if (!db) {
      credentials = prepareDatabaseCredentials(env);
      const config = { env: STAGING_ENV, timeout: 15000 };
      if (credentials.options) Object.assign(config, credentials.options);
      else if (env.CLOUDBASE_APIKEY) config.accessKey = env.CLOUDBASE_APIKEY;
      else if (env.TENCENTCLOUD_SECRETID && env.TENCENTCLOUD_SECRETKEY) {
        config.secretId = env.TENCENTCLOUD_SECRETID;
        config.secretKey = env.TENCENTCLOUD_SECRETKEY;
        if (env.TENCENTCLOUD_SESSIONTOKEN) config.sessionToken = env.TENCENTCLOUD_SESSIONTOKEN;
      } else throw new Error('Backend credentials are required through restricted configuration');
      db = (cloudbase || require('../../omo-mqtt-bridge/node_modules/@cloudbase/node-sdk')).init(config).database();
    }
    const scoped = restrictPaymentDatabase(db);
    const record = recordFrom(await scoped.collection(COLLECTION).doc(input.preparationRef).get());
    validateRecord(record, input.preparationRef, now());
    if (!input.apply) {
      return { status: 'DRY_RUN_NO_DATABASE_WRITE', target: 'staging', preparationRef: input.preparationRef,
        preparationStatus: record.status, expiresAt: record.expiresAt, candidateWritten: false };
    }
    const confirmedAt = record.status === 'confirmed' ? new Date(record.confirmedAt) : new Date(now());
    const preview = { ...record, status: 'confirmed', confirmedAt, operatorRef: input.operatorRef, evidenceRef: input.evidenceRef };
    inspectOutput(input.output, candidateFor(preview));
    const confirmed = await runTransaction(scoped, async transaction => {
      const document = transaction.collection(COLLECTION).doc(input.preparationRef);
      const current = recordFrom(await document.get());
      validateRecord(current, input.preparationRef, now());
      if (current.openid !== record.openid || current.sessionRef !== record.sessionRef || current.expiresAt !== record.expiresAt) {
        throw new Error('Identity preparation changed during confirmation');
      }
      if (current.status === 'confirmed') {
        if (current.operatorRef !== input.operatorRef || current.evidenceRef !== input.evidenceRef) {
          throw new Error('Existing identity confirmation evidence cannot be replaced');
        }
        return current;
      }
      const update = { status: 'confirmed', confirmedAt, operatorRef: input.operatorRef,
        evidenceRef: input.evidenceRef, updatedAt: confirmedAt };
      await document.update(update);
      return { ...current, ...update };
    });
    writeCandidate(input.output, candidateFor(confirmed));
    return { status: 'PAYER_IDENTITY_CONFIRMED', target: 'staging', preparationRef: input.preparationRef, candidateWritten: true };
  } finally {
    credentials?.cleanup();
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const value = key => args.includes(key) ? args[args.indexOf(key) + 1] : undefined;
  const input = {
    target: value('--target'), preparationRef: value('--preparation-ref'), output: value('--output'),
    operatorRef: value('--operator-ref'), evidenceRef: value('--evidence-ref'),
    confirmPayerIdentity: args.includes('--confirm-payer-identity'), apply: args.includes('--apply')
  };
  confirmIdentity(input).then(result => console.log(JSON.stringify(result))).catch(() => {
    console.error('身份登记未确认完成，请核对目标、本人编号、权限及输出目录后回读；相同证据可重试。');
    process.exitCode = 1;
  });
}

module.exports = { confirmIdentity };
