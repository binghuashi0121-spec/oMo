const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const normalized = text => text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function preserveOnlineEnvelope(text, online) {
  const start = online.indexOf('    const timestamp = Date.now();', online.indexOf('async function handleSendCommand'));
  const end = online.indexOf('\n\n    if (!topic', start);
  if (start < 0 || end < 0) throw new Error('Online command envelope changed; manual source review required');
  return text.replace("const { PLATFORM_COMMAND_QOS, buildPlatformCommandEnvelope } = require('./protocolEnvelope');\n", '')
    .replace('    const payload = buildPlatformCommandEnvelope(messageType, command);', online.slice(start, end))
    .replace('qos: PLATFORM_COMMAND_QOS', 'qos: 2');
}
function prepareRelease({ onlineDir, baselineDir, outputDir, sourceRoot = root, sourceSnapshotDigest = null, sourceRevision = null, sourceGitHead = null }) {
  if (fs.existsSync(outputDir)) throw new Error('Output already exists; preserve previous release candidates');
  const online = normalized(fs.readFileSync(path.join(onlineDir, 'app.js'), 'utf8'));
  const baseFiles = ['app.js','tripGateway.js','tripPricing.js','transactionDb.js','cloudbaseIdentity.js','stagingSimulation.js','vehicleSimulatorCore.js','stagingMqttPolicy.js','telemetryPolicy.js','mqttRuntimePolicy.js','commandPolicy.js','package.json','package-lock.json','Dockerfile','.dockerignore'];
  const onlineFiles = {};
  let baselineArtifactDigest=null;
  if (fs.existsSync(path.join(baselineDir,'manifest.json'))) {
    if (!/^mqtt-bridge-staging-\d{3,}$/.test(sourceRevision || '')) throw new Error('Verified candidate baseline requires an explicit staging revision');
    const {verifyCandidate}=require('../release/release-record');
    const previous=verifyCandidate(baselineDir);
    verifyCandidate(baselineDir,onlineDir);
    Object.assign(onlineFiles,previous.files);baselineArtifactDigest=previous.artifactDigest;
  } else {
    if (sourceRevision && sourceRevision!=='022') throw new Error('Legacy baseline supports only revision 022');
    sourceRevision='022';
    const baseline=normalized(fs.readFileSync(path.join(baselineDir,'omo-mqtt-bridge/app.js'),'utf8'));
    const harmonized=preserveOnlineEnvelope(baseline,online).replace('    mqttClient.publish(', '    // Match the vehicle vendor\'s known-working publisher. QoS 2 only affects\n    // delivery of platform commands; telemetry subscriptions remain QoS 0.\n    mqttClient.publish(');
    if(harmonized!==online)throw new Error('Local baseline and online source have unreviewed differences');
    for (const file of baseFiles) {
      const bytes=fs.readFileSync(path.join(onlineDir,file));onlineFiles[file]=digest(bytes);
      if(file!=='app.js' && normalized(bytes.toString('utf8'))!==normalized(fs.readFileSync(path.join(baselineDir,'omo-mqtt-bridge',file),'utf8')))throw new Error(`Unreviewed online baseline difference: ${file}`);
    }
  }
  fs.mkdirSync(outputDir, { recursive: true, mode: 0o700 });
  const bridgeDir = path.join(outputDir, 'bridge');fs.mkdirSync(bridgeDir, {mode:0o700});
  for (const file of baseFiles) fs.copyFileSync(path.join(sourceRoot,'omo-mqtt-bridge',file),path.join(bridgeDir,file));
  const app = preserveOnlineEnvelope(normalized(fs.readFileSync(path.join(sourceRoot,'omo-mqtt-bridge/app.js'),'utf8')), online);
  fs.writeFileSync(path.join(bridgeDir,'app.js'), app);
  for (const file of ['paymentAcceptance.js','paymentService.js','billingEvidence.js','paymentGateway.js','wechatPayProvider.js','paymentIdentity.js','mqttClientIdentity.js']) fs.copyFileSync(path.join(sourceRoot,'omo-mqtt-bridge',file),path.join(bridgeDir,file));
  // The CLI creates this file before upload when absent. Seal it explicitly so
  // the downloaded artifact has exactly the inventory reviewed before deploy.
  fs.writeFileSync(path.join(bridgeDir,'cloudbaserc.json'), JSON.stringify({
    envId:'omo-platform-staging-d5a30d0fd8f', $schema:'https://static.cloudbase.net/cli/cloudbaserc.schema.json',
    cloudrun:{name:'mqtt-bridge-staging'}
  }, null, 2)+'\n');
  const files = {};
  for (const file of fs.readdirSync(bridgeDir)) {
    const filename = path.join(bridgeDir,file);files[file]=digest(fs.readFileSync(filename));
    if (file.endsWith('.js')) { const result=spawnSync(process.execPath,['--check',filename],{encoding:'utf8'});if(result.status!==0)throw new Error(`Candidate syntax failed: ${file}`); }
  }
  const manifest = { status:'LOCAL_CANDIDATE_NOT_DEPLOYED', targetEnv:'omo-platform-staging-d5a30d0fd8f', targetService:'mqtt-bridge-staging', sourceRevision, sourceGitHead, baselineArtifactDigest,
    preservedOnlineCommandEnvelope:true, paymentsEnabled:false, acceptanceEnabled:false, databaseModified:false, files,
    sourceSnapshotDigest, onlineSourceHashes: onlineFiles, artifactDigest: digest(JSON.stringify(files)),
    remainingGates:['supplier_meter_policy_and_samples','merchant_onboarding','payment_identity_function_deployment','backend_only_database_rules','callback_routing','real_payment_and_refund','safe_vehicle_release','production_environment_access','phone_regression','review','formal_publish_approval'] };
  fs.writeFileSync(path.join(outputDir,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{mode:0o600});
  return manifest;
}
if (require.main===module) {
  try { const [onlineDir,baselineDir,outputDir,snapshotDir,sourceRevision]=process.argv.slice(2);if(!onlineDir||!baselineDir||!outputDir||!snapshotDir)throw new Error('Usage: node scripts/payment/prepare-release.js <downloaded-online> <verified-candidate-or-legacy-022-baseline> <new-output-dir> <verified-source-snapshot> [staging-revision]');
    const snapshot = require('../release/source-snapshot').verifySnapshot(snapshotDir);
    const m=prepareRelease({onlineDir,baselineDir,outputDir,sourceRoot:path.join(snapshotDir,'source'),sourceSnapshotDigest:snapshot.sourceDigest,sourceRevision,sourceGitHead:snapshot.gitHead});console.log(JSON.stringify({status:m.status,files:Object.keys(m.files).length,target:m.targetEnv,preservedOnlineCommandEnvelope:true,sourceSnapshotDigest:m.sourceSnapshotDigest}));
  } catch(err) {console.error(err.message);process.exitCode=1;}
}
module.exports={prepareRelease};
