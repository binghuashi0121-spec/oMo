'use strict';

// A separate JS thread and SQLite connection per writer. The test starts
// each transaction only after both readers have observed the free vehicle.
require('tsx/cjs');
const { DatabaseSync } = require('node:sqlite');
const { parentPort, workerData } = require('node:worker_threads');
const { PilotLedger } = require('./ledger.ts');
const { PilotError } = require('./scene.ts');
const { file, label, request, gate } = workerData;
const db = new DatabaseSync(file);
try {
  const ledger = new PilotLedger(db, Date.now());
  parentPort.postMessage('ready');
  if (Atomics.wait(gate, 0, 0, 10000) === 'timed-out') throw new Error('writer timeout');
  const result = ledger.execute({ role: 'rider', subject: label }, request, Date.now());
  parentPort.postMessage(result.result.vehicle.occupied ? 'occupied' : 'failed');
} catch (err) {
  if (!(err instanceof PilotError)) throw err;
  parentPort.postMessage(err.code);
} finally {
  db.close();
}
