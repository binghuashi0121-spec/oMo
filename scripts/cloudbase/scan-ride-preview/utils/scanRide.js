const { readPhaseOneSimulationAccess } = require('./phaseOneSimulationPreview');
const VEHICLE = 'OMO_SIM_PHASE1_0001';
const HOME = '/pages/shouye2/shouye2';
const ROUTES = {
  '/vehicles/available': [], '/vehicleStatus': ['ugvID'], '/trip/active': [], '/trip/list': [],
  '/trip/detail': ['tripId'], '/trip/unlock': ['ugvID'], '/trip/start': ['tripId'],
  '/trip/runtime': ['runtimeId', 'parkingAction', 'operationId'], '/trip/end': ['tripId']
};
const UI_ERRORS = { 400: '操作参数无效', 401: '请回首页重新登录', 403: '此账号或车辆未获本次预览权限', 404: '未找到本次模拟行程', 409: '行程状态已变化，请刷新原单', 503: '模拟行程服务暂未就绪' };
function validId(id) { return typeof id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(id); }
async function request(path, data = {}) {
  const keys = ROUTES[path];
  if (!keys || !Array.isArray(keys) || keys.some(k => !validId(data[k])) ||
      (keys.includes('ugvID') && data.ugvID !== VEHICLE) ||
      (keys.includes('parkingAction') && !['start', 'end'].includes(data.parkingAction))) {
    throw new Error('请扫描本次指定模拟车的二维码');
  }
  const app = getApp(), access = readPhaseOneSimulationAccess(app);
  if (!access.token) throw new Error(access.blocked === 'verification' ? '请回首页完成登录状态核验' : '请用指定微信登录开发预览');
  const payload = {};
  for (const key of keys) payload[key] = data[key];
  let response;
  try {
    response = await wx.cloud.callFunction({ name: 'scanRideSimulationPg', config: { env: access.env },
      data: { path, token: access.token, data: payload } });
  } catch { throw new Error('未收到服务端回复，请刷新原行程'); }
  const result = response?.result;
  if (readPhaseOneSimulationAccess(app).token !== access.token) throw new Error('登录状态已变化，请回首页');
  if (result?.code === 401) app.logout('expired');
  if (result?.code !== 0) throw new Error(UI_ERRORS[result?.code] || '模拟行程操作未成功，请核对原单');
  return result.data;
}
function ridePage(tripId) {
  return '/pages/jinhangzhong/jinhangzhong?tripId=' + encodeURIComponent(tripId) + '&ugvID=' + VEHICLE;
}
function receiptPage(tripId) {
  return '/pages/tuikuan/tuikuan?tripId=' + encodeURIComponent(tripId);
}
function home() { wx.reLaunch({ url: HOME }); }
function dialog(error) {
  wx.showModal({ title: '模拟行程', content: error.message || '请刷新重试', showCancel: false });
}
function formatClock(ms) {
  const seconds = Math.floor(Math.max(0, ms) / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(n => String(n).padStart(2, '0')).join(':');
}
function sameTrip(detail, tripId) {
  return detail && detail.trip && (detail.trip.tripId || detail.trip._id) === tripId &&
    (detail.trip.ugvID || detail.trip.vehicleId) === VEHICLE && detail.trip.simulation === true;
}
module.exports = { VEHICLE, validId, request, ridePage, receiptPage, home, dialog, formatClock, sameTrip };
