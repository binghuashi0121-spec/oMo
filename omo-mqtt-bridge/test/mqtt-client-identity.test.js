const test=require('node:test'),assert=require('node:assert/strict');
const {stagingInstanceClientId}=require('../mqttClientIdentity');
test('staging instances do not compete for the same MQTT session; reconnect identity stays stable',()=>{
  const a=stagingInstanceClientId('omo-mqtt-bridge-staging','instance-a');
  assert.equal(a,stagingInstanceClientId('omo-mqtt-bridge-staging','instance-a'));
  assert.notEqual(a,stagingInstanceClientId('omo-mqtt-bridge-staging','instance-b'));
  assert.equal(a.length,23);assert.match(a,/^omo-stg-[a-f0-9]{15}$/);
});
test('staging identity cannot be used with a different configured client namespace',()=>{
  assert.throws(()=>stagingInstanceClientId('production-client'));
  assert.throws(()=>stagingInstanceClientId('omo-mqtt-bridge-staging',''));
});
