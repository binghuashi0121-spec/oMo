const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {prepareRelease}=require('../payment/prepare-release');
const {verifyCandidate}=require('./release-record');
test('CLI metadata is sealed before upload and any later file insertion fails verification',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'omo-candidate-test-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const onlineDir=path.join(root,'online'),baselineDir=path.join(root,'baseline'),sourceRoot=path.join(root,'source'),outputDir=path.join(root,'candidate');
  for(const dir of [onlineDir,path.join(baselineDir,'omo-mqtt-bridge'),path.join(sourceRoot,'omo-mqtt-bridge')])fs.mkdirSync(dir,{recursive:true});
  const local="const { PLATFORM_COMMAND_QOS, buildPlatformCommandEnvelope } = require('./protocolEnvelope');\nasync function handleSendCommand() {\n    const payload = buildPlatformCommandEnvelope(messageType, command);\n\n    if (!topic) return;\n    mqttClient.publish(topic, payload, { qos: PLATFORM_COMMAND_QOS });\n}\n";
  const block='    const timestamp = Date.now();\n    const payload = { timestamp };';
  const online=local.replace("const { PLATFORM_COMMAND_QOS, buildPlatformCommandEnvelope } = require('./protocolEnvelope');\n",'').replace('    const payload = buildPlatformCommandEnvelope(messageType, command);',block).replace('qos: PLATFORM_COMMAND_QOS','qos: 2').replace('    mqttClient.publish(',"    // Match the vehicle vendor's known-working publisher. QoS 2 only affects\n    // delivery of platform commands; telemetry subscriptions remain QoS 0.\n    mqttClient.publish(");
  const base=['app.js','tripGateway.js','tripPricing.js','transactionDb.js','cloudbaseIdentity.js','stagingSimulation.js','vehicleSimulatorCore.js','stagingMqttPolicy.js','telemetryPolicy.js','mqttRuntimePolicy.js','commandPolicy.js','package.json','package-lock.json','Dockerfile','.dockerignore'];
  for(const name of base){const text=name==='app.js'?online:name.endsWith('.js')?'module.exports={};\n':name.endsWith('.json')?'{}\n':'';fs.writeFileSync(path.join(onlineDir,name),text);fs.writeFileSync(path.join(baselineDir,'omo-mqtt-bridge',name),name==='app.js'?local:text);fs.writeFileSync(path.join(sourceRoot,'omo-mqtt-bridge',name),name==='app.js'?local:text);}
  for(const name of ['paymentAcceptance.js','paymentService.js','billingEvidence.js','paymentGateway.js','wechatPayProvider.js','paymentIdentity.js','mqttClientIdentity.js'])fs.writeFileSync(path.join(sourceRoot,'omo-mqtt-bridge',name),'module.exports={};\n');
  const m=prepareRelease({onlineDir,baselineDir,sourceRoot,outputDir,sourceSnapshotDigest:'a'.repeat(64)});
  assert.ok(m.files['cloudbaserc.json']);assert.equal(Object.keys(m.files).length,23);
  const config=JSON.parse(fs.readFileSync(path.join(outputDir,'bridge/cloudbaserc.json')));
  assert.equal(config.envId,m.targetEnv);assert.equal(config.cloudrun.name,m.targetService);
  assert.equal(verifyCandidate(outputDir).artifactDigest,m.artifactDigest);
  const next=path.join(root,'next-candidate');
  const upgraded=prepareRelease({onlineDir:path.join(outputDir,'bridge'),baselineDir:outputDir,sourceRoot,outputDir:next,sourceSnapshotDigest:'b'.repeat(64),sourceRevision:'mqtt-bridge-staging-024'});
  assert.equal(upgraded.sourceRevision,'mqtt-bridge-staging-024');assert.equal(upgraded.baselineArtifactDigest,m.artifactDigest);
  assert.equal(Object.keys(upgraded.onlineSourceHashes).length,23);
  assert.throws(()=>prepareRelease({onlineDir:path.join(outputDir,'bridge'),baselineDir:outputDir,sourceRoot,outputDir:path.join(root,'missing-revision'),sourceSnapshotDigest:'b'.repeat(64)}),/explicit staging revision/);
  fs.writeFileSync(path.join(outputDir,'bridge/unreviewed.js'),'');
  assert.throws(()=>verifyCandidate(outputDir),/inventory mismatch/);
});
