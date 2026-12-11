'use strict';
const fs = require('node:fs');
const path = require('node:path');
if (process.argv.length !== 3) throw new Error('Usage: node assemble.cjs <new source directory>');
const directory = path.resolve(process.argv[2]);
fs.mkdirSync(directory, { mode: 0o700 });
fs.mkdirSync(path.join(directory, 'shared'));
const prior = path.join(__dirname, '../phase-one-simulation');
for (const name of ['index.js', 'ride.js']) fs.copyFileSync(path.join(__dirname, name), path.join(directory, name));
fs.copyFileSync(path.join(prior, 'simulation.js'), path.join(directory, 'shared/simulation.js'));
fs.copyFileSync(path.join(__dirname, '../../../omo-mqtt-bridge/tripPricing.js'), path.join(directory, 'shared/tripPricing.js'));
for (const name of ['package.json', 'package-lock.json']) {
  const data = JSON.parse(fs.readFileSync(path.join(prior, name), 'utf8'));
  data.name = 'scan-ride-simulation-pg';
  if (data.packages) data.packages[''].name = data.name;
  fs.writeFileSync(path.join(directory, name), JSON.stringify(data, null, 2) + '\n');
}
