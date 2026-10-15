const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {spawnSync} = require('node:child_process');
const {verifySnapshot} = require('./source-snapshot');
const {checkDependencies} = require('./check-dependencies');
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function inventory(directory, relative = '', result = {}) {
  for (const entry of fs.readdirSync(path.join(directory,relative),{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))) {
    const name = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) inventory(directory,name,result);
    else if (entry.isSymbolicLink()) throw new Error(`Unexpected function bundle symlink: ${name}`);
    else result[name]=digest(fs.readFileSync(path.join(directory,name)));
  }
  return result;
}
function prepareFunctions(snapshotDir, outputDir) {
  const snapshot=verifySnapshot(snapshotDir),sourceRoot=path.join(snapshotDir,'source');
  checkDependencies(sourceRoot);
  if (fs.existsSync(outputDir)) throw new Error('Function output already exists');
  fs.mkdirSync(outputDir,{recursive:true,mode:0o700});
  const root=path.join(sourceRoot,'omo-mini-program/cloudfunctions');
  const functions={};
  for (const entry of fs.readdirSync(root,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || !fs.existsSync(path.join(root,entry.name,'package.json'))) continue;
    const destination=path.join(outputDir,entry.name);
    fs.cpSync(path.join(root,entry.name),destination,{recursive:true});
    const log=path.join(outputDir,`${entry.name}.install.log`);
    const fd=fs.openSync(log,'wx',0o600);
    const install=spawnSync('npm',['ci','--omit=dev','--ignore-scripts','--no-audit','--no-fund','--bin-links=false'],{cwd:destination,stdio:['ignore',fd,fd],timeout:180000});
    fs.closeSync(fd);
    if (install.status !== 0) throw new Error(`Clean function install failed: ${entry.name}; see install log`);
    const smoke=spawnSync(process.execPath,['-e',"const f=require('./index.js'); if(typeof f.main!=='function')throw new Error('main export missing');"],{cwd:destination,encoding:'utf8',timeout:20000});
    fs.writeFileSync(path.join(outputDir,`${entry.name}.smoke.log`),(smoke.stdout||'')+(smoke.stderr||''),{mode:0o600,flag:'wx'});
    if (smoke.status !== 0) throw new Error(`Real SDK module smoke failed: ${entry.name}; see smoke log`);
    const files=inventory(destination);
    functions[entry.name]={files,bundleDigest:digest(JSON.stringify(files)),installDependency:false};
    console.log(`Verified function bundle: ${entry.name}`);
  }
  const manifest={status:'LOCAL_FUNCTION_BUNDLES_NOT_DEPLOYED',sourceSnapshotDigest:snapshot.sourceDigest,node:process.version,functions,
    note:'Runtime dependencies vendored with npm ci --ignore-scripts; deployment must disable online dependency installation. Import smoke does not invoke functions or prove cloud identity.'};
  fs.writeFileSync(path.join(outputDir,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{mode:0o600,flag:'wx'});
  return manifest;
}
if(require.main===module) {
  try { const [snapshot,output]=process.argv.slice(2);if(!snapshot||!output)throw new Error('Usage: node scripts/release/prepare-functions.js <verified-snapshot> <new-output-dir>');prepareFunctions(path.resolve(snapshot),path.resolve(output)); }
  catch(err) {console.error(err.message);process.exitCode=1;}
}
module.exports={prepareFunctions,inventory};
