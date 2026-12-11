'use strict';
const cloud = require('wx-server-sdk');
const { buildRun } = require('./ride');
const run = buildRun(require('./shared/simulation'), require('./shared/tripPricing'));
cloud.init({ env: 'omo-new-staging-d8fzvpuu8a129872' });
exports.main = (event) => run({ db: cloud.database(), context: cloud.getWXContext(), event, env: process.env });
