const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {createSnapshot,verifySnapshot} = require('./source-snapshot');
const {verifyCandidate,recordDeployment} = require('./release-record');
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
function fixture(t) {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'omo-release-test-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));return directory;
}
test('snapshot restores exact dirty source and lockfile without secrets; later edits cannot change frozen copy',t=>{
  const dir=fixture(t),root=path.join(dir,'workspace'),output=path.join(dir,'snapshot');
  fs.mkdirSync(path.join(root,'omo-mqtt-bridge'),{recursive:true});
  fs.writeFileSync(path.join(root,'omo-mqtt-bridge','app.js'),'const working = 1;');
  fs.writeFileSync(path.join(root,'omo-mqtt-bridge','package-lock.json'),'{}');
  fs.chmodSync(path.join(root,'omo-mqtt-bridge','app.js'),0o700);
  fs.writeFileSync(path.join(root,'omo-mqtt-bridge','.env'),'EXAMPLE_SECRET=synthetic');
  const m=createSnapshot(output,{root});assert.equal(Object.keys(m.files).length,2);assert.ok(m.excluded.includes('omo-mqtt-bridge/.env'));
  fs.writeFileSync(path.join(root,'omo-mqtt-bridge','app.js'),'const working = 2;');
  assert.equal(verifySnapshot(output).sourceDigest,m.sourceDigest);
  assert.equal(fs.readFileSync(path.join(output,'source/omo-mqtt-bridge/app.js'),'utf8'),'const working = 1;');
  assert.ok(fs.statSync(path.join(output,'source/omo-mqtt-bridge/app.js')).mode & 0o100);
  fs.writeFileSync(path.join(output,'source/omo-mqtt-bridge/app.js'),'edited');
  assert.throws(()=>verifySnapshot(output),/mismatch/);assert.throws(()=>createSnapshot(output,{root}),/already exists/);
});
test('snapshot rejects symlinks, embedded private keys and extra files',t=>{
  const dir=fixture(t),root=path.join(dir,'workspace');fs.mkdirSync(path.join(root,'omo-mqtt-bridge'),{recursive:true});
  const file=path.join(root,'omo-mqtt-bridge/app.js');fs.writeFileSync(file,['-----BEGIN ', 'PRIVATE KEY-----'].join(''));
  assert.throws(()=>createSnapshot(path.join(dir,'key'),{root}),/Private key/);
  fs.writeFileSync(file,'const ok=1');fs.symlinkSync(file,path.join(root,'omo-mqtt-bridge/link.js'));
  assert.throws(()=>createSnapshot(path.join(dir,'link'),{root}),/symlink/);fs.unlinkSync(path.join(root,'omo-mqtt-bridge/link.js'));
  const output=path.join(dir,'snapshot');createSnapshot(output,{root});fs.writeFileSync(path.join(output,'source/extra.js'),'extra');
  assert.throws(()=>verifySnapshot(output),/Unexpected/);
});
test('deployment record requires exact downloaded source, target, provenance and evidence; cannot overwrite',t=>{
  const dir=fixture(t),candidate=path.join(dir,'candidate');fs.mkdirSync(path.join(candidate,'bridge'),{recursive:true});
  fs.writeFileSync(path.join(candidate,'bridge/app.js'),'const artifact=1;');
  const files={'app.js':sha('const artifact=1;')};
  const manifest={status:'LOCAL_CANDIDATE_NOT_DEPLOYED',sourceSnapshotDigest:'a'.repeat(64),files,artifactDigest:sha(JSON.stringify(files)),targetEnv:'staging',targetService:'bridge'};
  fs.writeFileSync(path.join(candidate,'manifest.json'),JSON.stringify(manifest));assert.equal(verifyCandidate(candidate).artifactDigest,manifest.artifactDigest);
  const downloaded=path.join(dir,'downloaded');fs.cpSync(path.join(candidate,'bridge'),downloaded,{recursive:true});
  const observation={envId:'staging',service:'bridge',revision:'023',observedAt:'2026-10-15T00:00:00Z',trafficPercent:100,configurationEvidenceSha256:'b'.repeat(64),acceptanceEvidenceSha256:'c'.repeat(64),rollbackRevision:'022'};
  const outputPath=path.join(dir,'record.json');
  assert.throws(()=>recordDeployment({candidateDir:candidate,downloadedDir:downloaded,observation:{...observation,envId:'production'},outputPath}),/must match/);
  fs.writeFileSync(path.join(downloaded,'app.js'),'changed');
  assert.throws(()=>recordDeployment({candidateDir:candidate,downloadedDir:downloaded,observation,outputPath}),/mismatch/);
  fs.writeFileSync(path.join(downloaded,'app.js'),'const artifact=1;');
  assert.equal(recordDeployment({candidateDir:candidate,downloadedDir:downloaded,observation,outputPath}).revision,'023');
  assert.throws(()=>recordDeployment({candidateDir:candidate,downloadedDir:downloaded,observation,outputPath}),/EEXIST/);
});
