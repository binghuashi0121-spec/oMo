// Used only in the scanner acceptance build. Ordinary page bridge calls are read-only.
const { request, VEHICLE } = require('./scanRide');
const allowed = new Set(['/vehicles/available', '/trip/active', '/trip/detail', '/trip/list', '/vehicleStatus']);
async function callBridge({ path, method = 'GET', data = {} }) {
  if (method !== 'GET' || !allowed.has(path)) return { code: 403, msg: '此操作未在模拟行程预览中开放' };
  if (path === '/vehicleStatus' && data.ugvID !== VEHICLE) return { code: 404, msg: '请扫描本次模拟车' };
  try { return { code: 0, data: await request(path, data) }; }
  catch (e) { return { code: 403, msg: e.message }; }
}
const isBridgeSuccess = result => result?.code === 0;
module.exports = { callBridge, isBridgeSuccess };
