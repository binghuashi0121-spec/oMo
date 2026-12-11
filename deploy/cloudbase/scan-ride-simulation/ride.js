'use strict';

const { createHash } = require('node:crypto');
const APP_ID = 'wx5a2a75a6b09155e7';
const BATCH = 'scan-ride-20261211-v1';
const VEHICLE = 'OMO_SIM_PHASE1_0001';
const AREA = 'oumo-phase1-simulation';
const routes = new Map([
  ['/vehicles/available', []], ['/vehicleStatus', ['ugvID']], ['/trip/active', []], ['/trip/list', []],
  ['/trip/unlock', ['ugvID']], ['/trip/detail', ['tripId']], ['/trip/start', ['tripId']],
  ['/trip/runtime', ['runtimeId', 'parkingAction', 'operationId']], ['/trip/end', ['tripId']]
]);
const ok = (data) => ({ code: 0, msg: 'ok', data });
const fail = (code, msg) => ({ code, msg });
const stateConflict = () => fail(409, '模拟行程状态冲突，请刷新原订单');
const pose = { latitude: 28.17417, longitude: 112.94170 };
const minute = 60_000;

function fixedIds(shared) {
  const ids = shared.batchReferences(BATCH);
  return { ...ids, settleId: createHash('sha256').update('settle:' + ids.orderId).digest('hex').slice(0, 24) };
}

function idsMatch(record, owner, ids) {
  return record && record.acceptanceBatchId === BATCH && record.scenicAreaId === AREA &&
    record.vehicleId === VEHICLE && record.tripId === ids.orderId && record.openid === owner.openid &&
    record.userId === owner.userId && record.appId === APP_ID && record.simulation === true && record.isDemo === true;
}

function validatePath(event) {
  const data = event?.data;
  const keys = routes.get(event?.path);
  if (!keys || !data || typeof data !== 'object' || Array.isArray(data) ||
      Object.keys(event).some(k => !['token','path','data','userInfo'].includes(k)) ||
      Object.keys(data).some(k => !keys.includes(k))) return false;
  if (keys.includes('ugvID') && data.ugvID !== VEHICLE) return false;
  if (event.path === '/trip/runtime') return ['start','end'].includes(data.parkingAction) &&
    typeof data.operationId === 'string' && /^[\w-]{1,128}$/.test(data.operationId);
  return true;
}

// Return only fields used by the rider UI. Identity remains on the server.
function forRider(record) {
  if (!record) return null;
  const { openid, _openid, userId, ...visible } = record;
  return visible;
}

function vehicleView(vehicle, nowMs) {
  return { _id: VEHICLE, ugvID: VEHICLE, vehicleId: VEHICLE, vehicleNo: VEHICLE, scenicAreaId: AREA,
    simulation: true, isDemo: true, status: vehicle.status, model: vehicle.model, vehicleModel: vehicle.model,
    ...pose, lat: pose.latitude, lng: pose.longitude, battery: 100, batteryPercent: 100, timestamp: nowMs };
}

function buildRun(shared, pricing) {
  const ids = fixedIds(shared);
  return async function run({ db, context, event, env, clock = Date.now }) {
    const owner = shared.accountContext(context, event?.token);
    if (!owner) return fail(401, '请使用新小程序微信手机号登录');
    if (env.SCAN_RIDE_TESTER_ID !== owner.userId) return fail(403, '当前微信账号无模拟行程验收权限');
    if (!validatePath(event)) return fail(400, '无效的模拟行程请求');
    const { path, data } = event;
    if ((routes.get(path).includes('tripId') && data.tripId !== ids.orderId) ||
        (routes.get(path).includes('runtimeId') && data.runtimeId !== ids.runtimeId)) return fail(404, '未找到本次模拟行程');
    try {
      return await db.runTransaction(async tx => {
        const now = clock(), actual = new Date(now);
        if (!await shared.authorize(tx, owner, now)) return fail(401, '微信登录已失效，请重新登录');
        const ref = (collection, id) => tx.collection(collection).doc(id);
        const get = (collection, id) => shared.readDoc(ref(collection, id));
        const insert = (collection, value) => shared.insertDocument(tx.collection(collection), value);
        const update = (collection, id, patch) => shared.updateDocument(ref(collection, id), patch);
        const vehicle = await get('vehicles', VEHICLE);
        if (!shared.matchesVehicle(vehicle) || vehicle.isDemo !== true) return stateConflict();

        if (path === '/vehicleStatus') return ok(vehicleView(vehicle, now));
        if (path === '/vehicles/available') return ok(vehicle.status === 'available' && !vehicle.activeOrderId ? [vehicleView(vehicle, now)] : []);

        const trip = await get('trips', ids.orderId);
        if (!trip) {
          if (path === '/trip/active') return ok(null);
          if (path === '/trip/list') return ok([]);
          if (path !== '/trip/unlock') return fail(404, '未找到本次模拟行程');
          if (env.SCAN_RIDE_CREATE_ENABLED !== 'true' || !(Date.parse(env.SCAN_RIDE_CREATE_UNTIL) > now)) return fail(403, '本批模拟行程的创建窗口已关闭');
          const area = await get('scenic_areas', AREA);
          if (vehicle.status !== 'available' || vehicle.activeOrderId || !area?.isDemo || area.status !== 'active' ||
              await get('trip_runtime', ids.runtimeId) || await get('trip_settlements', ids.settleId)) return stateConflict();
          const common = { acceptanceBatchId: BATCH, appId: APP_ID, openid: owner.openid, userId: owner.userId,
            tripId: ids.orderId, vehicleId: VEHICLE, ugvID: VEHICLE, scenicAreaId: AREA, isDemo: true, simulation: true,
            createdAt: actual, createTime: actual, updateTime: actual };
          const pending = { ...common, _id: ids.orderId, orderNo: ids.orderNo, runtimeId: ids.runtimeId, vehicleNo: VEHICLE,
            status: 'waiting_pickup', waitStartTime: actual, startTime: null, startAt: null, settleId: null,
            paymentProvider: 'demo', payStatus: 'unpaid', actualPaidFen: 0, cost: 0, originalAmountCents: 0,
            effectiveAmountCents: 0, durationMinutes: 0, distance: 0, distanceKm: 0 };
          await insert('trips', pending);
          await insert('trip_runtime', { ...common, _id: ids.runtimeId, parkingSessions: [], isTempParking: false,
            distanceMetersRaw: 0, simulationStage: 'reserved', simulationNowMs: now, lastUpdateAt: actual });
          await update('vehicles', VEHICLE, { activeOrderId: ids.orderId, status: 'active', updateTime: actual });
          return ok(forRider(pending));
        }

        if (!idsMatch(trip, owner, ids) || trip._id !== ids.orderId || trip.orderNo !== ids.orderNo ||
            trip.runtimeId !== ids.runtimeId || trip.paymentProvider !== 'demo' || trip.actualPaidFen !== 0 || trip.paymentId) return stateConflict();
        const runtime = await get('trip_runtime', ids.runtimeId);
        if (!idsMatch(runtime, owner, ids) || runtime._id !== ids.runtimeId) return stateConflict();
        const stage = runtime.simulationStage;
        if (stage !== 'completed' && (vehicle.activeOrderId !== ids.orderId || vehicle.status !== 'active')) return stateConflict();
        const tripView = forRider(trip);
        if (path === '/trip/active') return ok(stage === 'completed' ? null : tripView);
        if (path === '/trip/list') return ok([tripView]);
        if (path === '/trip/detail' || (path === '/trip/end' && stage === 'completed')) {
          const settled = stage === 'completed' ? await get('trip_settlements', ids.settleId) : null;
          if (stage === 'completed' && (!idsMatch(settled, owner, ids) || trip.settleId !== ids.settleId ||
              settled.paymentProvider !== 'demo' || settled.actualPaidFen !== 0 || settled.orderNo !== ids.orderNo)) return stateConflict();
          if (path === '/trip/end') return ok({ tripId: ids.orderId, settleId: ids.settleId, totalFee: settled.total });
          return ok({ trip: tripView, runtime: forRider(runtime), settlement: forRider(settled),
            billing: { originalAmountCents: trip.originalAmountCents, adjustmentAmountCents: 0, effectiveAmountCents: trip.effectiveAmountCents },
            vehicle: vehicleView(vehicle, now), simulationNowMs: runtime.simulationNowMs });
        }
        if (path === '/trip/unlock') return stage === 'completed' ? stateConflict() : ok(tripView);
        if (path === '/trip/start') {
          if (stage === 'completed') return stateConflict();
          if (stage !== 'reserved') return ok(tripView);
          await update('trip_runtime', ids.runtimeId, { simulationStage: 'driving', simulationNowMs: now, lastUpdateAt: actual });
          const patch = { status: 'active', startTime: actual, startAt: actual, updateTime: actual };
          await update('trips', ids.orderId, patch);
          return ok({ ...tripView, ...patch });
        }
        const startMs = new Date(trip.startTime).getTime();
        if (!trip.startTime || !Number.isFinite(startMs)) return stateConflict();
        const sessions = runtime.parkingSessions;
        if (!Array.isArray(sessions)) return stateConflict();
        if (path === '/trip/runtime') {
          const opening = data.parkingAction === 'start';
          const op = opening ? 'parkingStartOperationId' : 'parkingEndOperationId';
          if (runtime[op] === data.operationId) return ok(forRider(runtime));
          if (opening && stage === 'parked' || !opening && stage === 'resumed') return ok(forRider(runtime));
          if (opening ? stage !== 'driving' || sessions.length !== 0 : stage !== 'parked' || sessions.length !== 1 || sessions[0].endAt) return stateConflict();
          const nextMs = startMs + (opening ? 3 : 9) * minute;
          const parkingSessions = opening ? [{ startAt: new Date(nextMs), endAt: null }] : [{ ...sessions[0], endAt: new Date(nextMs) }];
          const patch = { [op]: data.operationId, simulationStage: opening ? 'parked' : 'resumed', parkingSessions,
            isTempParking: opening, simulationNowMs: nextMs, distanceMetersRaw: 1200, lastUpdateAt: actual, updateTime: actual };
          await update('trip_runtime', ids.runtimeId, patch);
          return ok(forRider({ ...runtime, ...patch }));
        }
        if (stage !== 'resumed' || trip.status !== 'active' || runtime.isTempParking || sessions.length !== 1 ||
            new Date(sessions[0].startAt).getTime() !== startMs + 3 * minute ||
            new Date(sessions[0].endAt).getTime() !== startMs + 9 * minute) return fail(409, '请先在手机完成一次临时停车和恢复用车');
        if (trip.settleId || await get('trip_settlements', ids.settleId)) return stateConflict();
        const endMs = startMs + 12 * minute, distanceMeters = 2400;
        const fee = pricing.calculateTripFees(endMs - startMs, distanceMeters, runtime, endMs);
        const cents = Math.round(fee.total * 100);
        const date = new Date(endMs);
        const amount = { originalAmountCents: cents, effectiveAmountCents: cents, actualPaidFen: 0 };
        await insert('trip_settlements', { ...amount, _id: ids.settleId, tripId: ids.orderId, orderId: ids.orderId, orderNo: ids.orderNo,
          acceptanceBatchId: BATCH, appId: APP_ID, openid: owner.openid, userId: owner.userId, vehicleId: VEHICLE, scenicAreaId: AREA,
          simulation: true, isDemo: true, provider: 'demo', paymentProvider: 'demo', pricingVersion: pricing.PRICING_VERSION,
          paymentStatus: 'demo_paid', settlementStatus: 'completed', fee, total: fee.total, depositAmount: 200,
          refundAmount: Math.max(0, 200 - fee.total), extraPayAmount: 0, createTime: actual, createdAt: actual, settledAt: actual, updateTime: actual });
        await update('trip_runtime', ids.runtimeId, { simulationStage: 'completed', simulationNowMs: endMs, distanceMetersRaw: distanceMeters,
          lastUpdateAt: actual, updateTime: actual });
        await update('trips', ids.orderId, { ...amount, status: 'completed', payStatus: 'demo_paid', settleId: ids.settleId,
          cost: fee.total, endTime: date, endAt: date, durationMinutes: fee.timeFee.minutesCeil, distanceKm: distanceMeters / 1000,
          distance: distanceMeters / 1000, endLocation: pose, endLocationSource: 'simulation', updateTime: actual });
        await update('vehicles', VEHICLE, { status: 'available', activeOrderId: null, updateTime: actual });
        return ok({ tripId: ids.orderId, settleId: ids.settleId, totalFee: fee.total });
      });
    } catch {
      return fail(503, '模拟行程服务暂不可用，请刷新原订单');
    }
  };
}

module.exports = { buildRun, fixedIds, APP_ID, BATCH, VEHICLE, AREA };
