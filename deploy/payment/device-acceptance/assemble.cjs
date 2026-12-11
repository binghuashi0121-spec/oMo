'use strict';
const fs = require('node:fs');
const path = require('node:path');

if (process.argv.length !== 3) throw new Error('Usage: node assemble.cjs <new-directory>');
const dest = path.resolve(process.argv[2]);
fs.mkdirSync(dest,{mode:0o700});
const root = path.resolve(__dirname,'../../..');
for (const name of ['index.js','handler.js','store.js','cashier.js','notifications.js']) {
  fs.copyFileSync(path.join(__dirname,name),path.join(dest,name));
}
fs.mkdirSync(path.join(dest,'shared'));
fs.copyFileSync(path.join(root,'omo-mqtt-bridge/wechatPayProvider.js'), path.join(dest,'shared/wechatPayProvider.js'));
fs.copyFileSync(path.join(root,'deploy/payment/internal-service/runtime-secrets.js'), path.join(dest,'shared/runtime-secrets.js'));
for (const name of ['package.json','package-lock.json']) {
  const json = JSON.parse(fs.readFileSync(path.join(root,'deploy/cloudbase/phase-one-simulation',name),'utf8'));
  json.name = 'omo-device-cashier-acceptance';
  if (json.packages) json.packages[''].name = json.name;
  fs.writeFileSync(path.join(dest,name),JSON.stringify(json,null,2)+'\n');
}
