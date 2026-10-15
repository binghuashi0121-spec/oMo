const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.resolve(__dirname, '../..');
function checkDependencies(root = ROOT) {
  const folders = ['omo-mqtt-bridge', 'omo-admin-api', 'omo-admin-web'];
  const functionRoot = path.join(root,'omo-mini-program/cloudfunctions');
  for (const entry of fs.readdirSync(functionRoot,{withFileTypes:true})) {
    if (entry.isDirectory() && fs.existsSync(path.join(functionRoot,entry.name,'package.json'))) folders.push(`omo-mini-program/cloudfunctions/${entry.name}`);
  }
  const packages = [];
  for (const folder of folders) {
    const pkg = JSON.parse(fs.readFileSync(path.join(root,folder,'package.json'),'utf8'));
    const lock = JSON.parse(fs.readFileSync(path.join(root,folder,'package-lock.json'),'utf8'));
    if (lock.lockfileVersion < 2 || !lock.packages?.['']) throw new Error(`Unsupported lockfile: ${folder}`);
    for (const kind of ['dependencies','devDependencies','optionalDependencies']) {
      for (const [name,version] of Object.entries(pkg[kind] || {})) {
        if (lock.packages[''][kind]?.[name] !== version) throw new Error(`Package/lock mismatch: ${folder}/${name}`);
        if (folder.includes('/cloudfunctions/') && !/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(version)) throw new Error(`Cloud function requires an exact dependency: ${folder}/${name}`);
      }
      for (const name of Object.keys(lock.packages[''][kind] || {})) {
        if (!(name in (pkg[kind] || {}))) throw new Error(`Stale root lock dependency: ${folder}/${name}`);
      }
    }
    for (const [name,record] of Object.entries(lock.packages)) {
      if (!name || record.link) continue;
      if (!record.integrity || !record.resolved?.startsWith('https://')) throw new Error(`Unverifiable locked dependency: ${folder}/${name}`);
    }
    packages.push({folder,dependencies:Object.keys(lock.packages).length-1});
  }
  return {verified:true,packages};
}
if (require.main === module) {
  try { console.log(JSON.stringify(checkDependencies(process.argv[2] || ROOT),null,2)); }
  catch(err) { console.error(err.message);process.exitCode=1; }
}
module.exports={checkDependencies};
