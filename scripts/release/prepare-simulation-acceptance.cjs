// Build from a freshly downloaded active revision; never deploy the working tree wholesale.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '../..');
const workspace = path.resolve(process.argv[2] || path.join(root, '.local-workspace/simulation-acceptance-20261111'));
function edit(file, before, after) {
  const text = fs.readFileSync(file, 'utf8');
  if (!text.includes(before)) throw new Error('BASELINE_MISMATCH_' + path.basename(file));
  fs.writeFileSync(file, text.replace(before, after));
}
function copy(from, to) { fs.cpSync(from, to, { recursive: true }); }
for (const service of ['admin-api-staging', 'mqtt-bridge-staging']) {
  const base = path.join(workspace, service + '-active');
  const candidate = path.join(workspace, service + '-candidate');
  if (fs.existsSync(candidate)) throw new Error('CANDIDATE_ALREADY_EXISTS');
  copy(base, candidate);
  if (service === 'admin-api-staging') {
    for (const file of ['src/domain/models.ts', 'src/domain/rules.ts', 'src/business/admin.dto.ts']) copy(path.join(root, 'omo-admin-api', file), path.join(candidate, file));
    fs.rmSync(path.join(candidate, 'public'), { recursive: true });
    copy(path.join(root, 'omo-admin-web/dist'), path.join(candidate, 'public'));
  } else {
    for (const file of ['stagingSimulation.js', 'stagingTripRouter.js', 'vehicleSimulatorCore.js', 'tripBilling.js', 'tripPricing.js', 'transactionDb.js', 'paymentIdentity.js', 'mqttClientIdentity.js']) copy(path.join(root, 'omo-mqtt-bridge', file), path.join(candidate, file));
    copy(path.join(root, 'omo-mqtt-bridge/tripGateway.js'), path.join(candidate, 'simulationTripGateway.js'));
    const app = path.join(candidate, 'app.js');
    edit(app, "const MQTT_CLIENT_ID = mqttRuntime.clientId;", "const MQTT_CLIENT_ID = TCB_ENV === 'omo-platform-staging-d5a30d0fd8f' && mqttRuntime.clientId === 'omo-mqtt-bridge-staging'\n  ? require('./mqttClientIdentity').stagingInstanceClientId(mqttRuntime.clientId) : mqttRuntime.clientId;");
    edit(app, "['', '/mqtt'].forEach((prefix) => {", `require('./stagingSimulation').registerStagingSimulation(app, {
  db, toGcj02: convertWgs84ToGcj02,
  toWgs84: (lat, lng) => { const point = convertWgs84ToGcj02(lat, lng); return { latitude: lat * 2 - point.latitude, longitude: lng * 2 - point.longitude }; }
});
require('./stagingTripRouter').registerStagingTripRoutes(app, {
  db, withTimeout, dbQueryTimeoutMs: DB_QUERY_TIMEOUT_MS,
  defaultScenicAreaId: DEFAULT_SCENIC_AREA_ID, isMqttConnected: () => mqttConnected
}, require('./simulationTripGateway').registerTripGatewayRoutes);

['', '/mqtt'].forEach((prefix) => {`);
    const gateway = path.join(candidate, 'tripGateway.js');
    edit(gateway, "const POSITION_STALE_MS", "const { readTripBilling } = require('./tripBilling');\n\nconst POSITION_STALE_MS");
    edit(gateway, 'function getVehicleAvailabilityStatus(vehicle) {', "function getVehicleAvailabilityStatus(vehicle) {\n  if (vehicle?.activeOrderId) return 'active';\n  if (vehicle?.activeReservationId) return 'reserved';\n  if (vehicle?.paymentHold) return 'maintenance';");
    for (const name of ['formatTripData', 'formatCompletedTrip']) {
      const text = fs.readFileSync(gateway, 'utf8');
      const start = text.indexOf('function ' + name + '(');
      const ret = text.indexOf('return {', start);
      if (start < 0 || ret < 0) throw Error('FORMAT_NOT_FOUND');
      fs.writeFileSync(gateway, text.slice(0,ret) + text.slice(ret).replace('return {', "return {\n    orderNo: trip.orderNo || trip._id || '',"));
    }
    edit(gateway, 'const list = sortTripsByLatest(result.data || []).map(formatCompletedTrip);', 'const list = await Promise.all(sortTripsByLatest(result.data || []).map(async trip => ({ ...formatCompletedTrip(trip), billing: await readTripBilling(db, trip) })));');
    edit(gateway, '        settlement,\n        runtime', '        settlement,\n        billing: await readTripBilling(db, trip, settlement),\n        runtime');
  }
  const changes=[];
  function walk(dir, relative='') { for(const item of fs.readdirSync(dir, {withFileTypes:true})) { const rel=path.join(relative,item.name); if(item.isDirectory()) walk(path.join(dir,item.name),rel); else {const bytes=fs.readFileSync(path.join(dir,item.name)); const original=path.join(base,rel); if(!fs.existsSync(original)||!bytes.equals(fs.readFileSync(original))) changes.push({file:rel,sha256:crypto.createHash('sha256').update(bytes).digest('hex')});}} }
  walk(candidate);
  fs.writeFileSync(path.join(workspace,service+'-delta.json'),JSON.stringify(changes,null,2));
  console.log(JSON.stringify({service,changedFiles:changes.length,sourceFiles:changes.filter(x=>!x.file.startsWith('public/')).map(x=>x.file)}));
}
