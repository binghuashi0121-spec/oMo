const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function verifyCandidate(directory, actualDir = path.join(directory, 'bridge')) {
  const m = JSON.parse(fs.readFileSync(path.join(directory,'manifest.json'),'utf8'));
  if (m.status !== 'LOCAL_CANDIDATE_NOT_DEPLOYED' || !/^[a-f0-9]{64}$/.test(m.sourceSnapshotDigest || '') || sha(JSON.stringify(m.files)) !== m.artifactDigest) throw new Error('Candidate lacks frozen source provenance');
  const expected = Object.keys(m.files).sort();
  if (!expected.length || JSON.stringify(fs.readdirSync(actualDir).sort()) !== JSON.stringify(expected)) throw new Error('Candidate file inventory mismatch');
  for (const name of expected) {
    if (name !== path.basename(name) || name === '.' || name === '..') throw new Error('Unsafe candidate path');
    const filename = path.join(actualDir,name);
    if (!fs.lstatSync(filename).isFile() || sha(fs.readFileSync(filename)) !== m.files[name]) throw new Error(`Candidate source mismatch: ${name}`);
  }
  return m;
}
function recordDeployment({ candidateDir, downloadedDir, observation, outputPath }) {
  const m = verifyCandidate(candidateDir);
  verifyCandidate(candidateDir, downloadedDir);
  if (observation.envId !== m.targetEnv || observation.service !== m.targetService || !observation.revision ||
      !Number.isFinite(Date.parse(observation.observedAt)) || observation.trafficPercent !== 100 ||
      !/^[a-f0-9]{64}$/.test(observation.configurationEvidenceSha256 || '') ||
      !/^[a-f0-9]{64}$/.test(observation.acceptanceEvidenceSha256 || '') ||
      !observation.rollbackRevision) throw new Error('Deployment observation must match target and include configuration/acceptance/rollback evidence');
  const record = { version:1, status:'SOURCE_MATCHED_DEPLOYMENT_OBSERVATION', sourceSnapshotDigest:m.sourceSnapshotDigest,
    sourceGitHead:m.sourceGitHead || null, baselineRevision:m.sourceRevision || null, baselineArtifactDigest:m.baselineArtifactDigest || null,
    artifactDigest:m.artifactDigest, envId:observation.envId, service:observation.service,
    revision:observation.revision, observedAt:observation.observedAt, trafficPercent:observation.trafficPercent,
    configurationEvidenceSha256:observation.configurationEvidenceSha256, acceptanceEvidenceSha256:observation.acceptanceEvidenceSha256,
    rollbackRevision:observation.rollbackRevision, files:m.files,
    limitation:'Source download verified locally; cloud state and acceptance must be established by referenced external evidence.' };
  fs.writeFileSync(outputPath,JSON.stringify(record,null,2)+'\n',{mode:0o600,flag:'wx'});
  return record;
}
if (require.main===module) {
  try {
    const [mode,candidateDir,downloadedDir,evidencePath,outputPath]=process.argv.slice(2);
    if (mode==='verify' && candidateDir) {
      const m=verifyCandidate(candidateDir);console.log(JSON.stringify({verified:true,status:m.status,artifactDigest:m.artifactDigest,files:Object.keys(m.files).length},null,2));
    } else if (mode==='record' && outputPath) {
      const r=recordDeployment({candidateDir,downloadedDir,observation:JSON.parse(fs.readFileSync(evidencePath,'utf8')),outputPath});
      console.log(JSON.stringify({status:r.status,revision:r.revision,artifactDigest:r.artifactDigest},null,2));
    } else throw new Error('Usage: node scripts/release/release-record.js verify <candidate> | record <candidate> <downloaded-source> <observation.json> <new-record.json>');
  } catch(err) {console.error(err.message);process.exitCode=1;}
}
module.exports={verifyCandidate,recordDeployment};
