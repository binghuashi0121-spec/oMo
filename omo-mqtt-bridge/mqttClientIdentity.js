const {createHash,randomBytes}=require('node:crypto');
function stagingInstanceClientId(base, instanceToken=randomBytes(16).toString('hex')) {
  if (base!=='omo-mqtt-bridge-staging' || typeof instanceToken!=='string' || !instanceToken) throw new Error('Invalid staging MQTT identity');
  // Keep one identity for the process lifetime, including reconnects. A new
  // instance must not disconnect the previous revision or a local test client.
  return `omo-stg-${createHash('sha256').update(`${base}:${instanceToken}`).digest('hex').slice(0,15)}`;
}
module.exports={stagingInstanceClientId};
