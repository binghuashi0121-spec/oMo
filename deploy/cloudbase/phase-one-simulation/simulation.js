const { createHash } = require('node:crypto');

const APP_ID = 'wx5a2a75a6b09155e7';
const ENV_ID = 'omo-new-staging-d8fzvpuu8a129872';
const VEHICLE_ID = 'OMO_SIM_PHASE1_0001';
const SCENIC_ID = 'oumo-phase1-simulation';
const ACTIONS = ['create', 'read', 'cancel'];
const EVENT_KEYS = new Set(['action', 'token', 'userInfo']);
const hash = value => createHash('sha256').update(value).digest('hex');
const failure = (code, msg) => ({ code, msg });
const unauthorized = () => failure(401, '请重新进行微信手机号登录');
const conflict = () => failure(409, '模拟订单或车辆状态冲突，请停止重试');
const success = trip => ({
  code: 0,
  data: trip ? { orderId: trip._id, orderNo: trip.orderNo, vehicleId: VEHICLE_ID, status: trip.status } : null,
});

async function readDoc(reference) {
  try {
    const { data } = await reference.get();
    return Array.isArray(data) ? data[0] ?? null : data ?? null;
  } catch (error) {
    if (/DATABASE_DOCUMENT_NOT_EXIST|document.*(?:not exist|not found)/i.test(
      [error.code, error.errCode, error.errMsg, error.message].join(' ')
    )) return null;
    throw error;
  }
}

function accountContext(context, token) {
  const openid = context?.OPENID;
  if (context?.APPID !== APP_ID || context.ENV !== ENV_ID || typeof openid !== 'string' ||
      !/^[A-Za-z0-9_-]{6,128}$/.test(openid) || typeof token !== 'string' ||
      !/^session_[a-f0-9]{64}$/.test(token)) return null;
  return { openid, userId: hash(JSON.stringify([APP_ID, openid])).slice(0, 24), tokenHash: hash(token) };
}

async function authorize(tx, identity, now) {
  const session = await readDoc(tx.collection('Session').doc(identity.userId));
  if (session?.userId !== identity.userId || session.openid !== identity.openid ||
      session.appId !== APP_ID || session.authSource !== 'wechat_phone' ||
      session.tokenHash !== identity.tokenHash || !(new Date(session.expireTime).getTime() > now)) return false;

  const user = await readDoc(tx.collection('User').doc(identity.userId));
  return user?.openid === identity.openid && user.appId === APP_ID && user.status === 'active';
}

function batchReferences(batchId) {
  const key = JSON.stringify([ENV_ID, APP_ID, batchId]);
  const orderHash = hash(`trip:${key}`);
  return {
    orderId: orderHash.slice(0, 24),
    orderNo: `OM${(BigInt(`0x${orderHash.slice(24, 40)}`) % 10n ** 16n).toString().padStart(16, '0')}`,
    runtimeId: hash(`runtime:${key}`).slice(0, 24),
  };
}

function matchesTrip(trip, ids, owner, batchId) {
  return trip._id === ids.orderId && trip.orderNo === ids.orderNo && trip.runtimeId === ids.runtimeId &&
    trip.openid === owner.openid && trip.userId === owner.userId && trip.appId === APP_ID &&
    trip.acceptanceBatchId === batchId && trip.scenicAreaId === SCENIC_ID && trip.vehicleId === VEHICLE_ID &&
    trip.ugvID === VEHICLE_ID && trip.simulation === true && trip.isDemo === true &&
    !trip.paymentId && !trip.paymentProvider && !trip.settleId && trip.payStatus === 'unpaid' &&
    ['waiting_pickup', 'cancelled'].includes(trip.status);
}

function matchesRuntime(runtime, ids, owner, batchId) {
  return runtime?._id === ids.runtimeId && runtime.tripId === ids.orderId && runtime.openid === owner.openid &&
    runtime.acceptanceBatchId === batchId && runtime.scenicAreaId === SCENIC_ID && runtime.vehicleId === VEHICLE_ID;
}

function matchesVehicle(vehicle) {
  return vehicle?._id === VEHICLE_ID && vehicle.ugvID === VEHICLE_ID && vehicle.scenicAreaId === SCENIC_ID &&
    vehicle.simulation === true && !vehicle.activeReservationId && !vehicle.paymentHold;
}

async function insertDocument(collection, data) {
  const inserted = await collection.add({ data });
  if (inserted?._id !== data._id) throw new Error('unexpected insert result');
}

async function updateDocument(reference, data) {
  const updated = await reference.update({ data });
  if (updated?.stats?.updated !== 1) throw new Error('unexpected update result');
}

async function createTrip(tx, ids, identity, batchId, now) {
  const areas = tx.collection('scenic_areas');
  const vehicles = tx.collection('vehicles');
  const vehicleReference = vehicles.doc(VEHICLE_ID);
  const area = await readDoc(areas.doc(SCENIC_ID));
  const vehicle = await readDoc(vehicleReference);
  const runtime = await readDoc(tx.collection('trip_runtime').doc(ids.runtimeId));
  if (runtime || (area && (area._id !== SCENIC_ID || area.isDemo !== true || area.status !== 'active')) ||
      (vehicle && (!matchesVehicle(vehicle) || vehicle.status !== 'available' || vehicle.activeOrderId != null))) {
    return conflict();
  }

  const date = new Date(now);
  const shared = { scenicAreaId: SCENIC_ID, vehicleId: VEHICLE_ID, ugvID: VEHICLE_ID,
    openid: identity.openid, acceptanceBatchId: batchId, createTime: date, updateTime: date };
  const trip = {
    ...shared, _id: ids.orderId, orderNo: ids.orderNo, runtimeId: ids.runtimeId,
    userId: identity.userId, appId: APP_ID, vehicleNo: VEHICLE_ID, simulation: true, isDemo: true,
    status: 'waiting_pickup', waitStartTime: date, createdAt: date, startTime: null, startAt: null,
    payStatus: 'unpaid', settleId: null, cost: 0, originalAmountCents: 0, effectiveAmountCents: 0,
    distance: 0, distanceKm: 0, durationMinutes: 0,
  };

  // Insert fixed IDs so a competing transaction cannot overwrite a committed record.
  if (!area) await insertDocument(areas, {
    _id: SCENIC_ID, name: '模拟验收场地', shortName: '模拟验收', status: 'active', isDemo: true,
    centerGcj02: { latitude: 28.17417, longitude: 112.94170 }, zoom: 18,
    routeGeoJson: { type: 'FeatureCollection', features: [] }, createdAt: date, updatedAt: date,
  });
  await insertDocument(tx.collection('trips'), trip);
  await insertDocument(tx.collection('trip_runtime'), {
    ...shared, _id: ids.runtimeId, tripId: ids.orderId, distanceMetersRaw: 0, isTempParking: false,
    parkingSessions: [], lastUpdateAt: date,
  });
  const occupation = { status: 'active', activeOrderId: ids.orderId, updateTime: date };
  if (vehicle) await updateDocument(vehicleReference, occupation);
  else await insertDocument(vehicles, {
    ...occupation, _id: VEHICLE_ID, ugvID: VEHICLE_ID, vehicleNo: VEHICLE_ID, scenicAreaId: SCENIC_ID,
    model: 'oMo 模拟车辆', simulation: true, isDemo: true, createdAt: date,
  });
  return success(trip);
}

async function runPhaseOneSimulation({ db, context, event, env, clock = Date.now }) {
  const identity = accountContext(context, event?.token);
  if (!identity) return unauthorized();

  try {
    return await db.runTransaction(async tx => {
      const now = clock();
      if (!await authorize(tx, identity, now)) return unauthorized();
      if (env.OMO_PHASE1_TESTER_ID !== identity.userId) return failure(403, '该账号未获模拟验收权限');
      const { action } = event;
      // WeChat may add userInfo to the event. Identity comes only from getWXContext() and the stored session.
      if (!ACTIONS.includes(action) || Object.keys(event).some(key => !EVENT_KEYS.has(key))) {
        return failure(400, '仅支持创建、读取或取消本批模拟订单');
      }
      const batchId = env.OMO_PHASE1_SIMULATION_BATCH_ID;
      if (typeof batchId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(batchId)) {
        return failure(503, '模拟验收批次未配置');
      }
      if (action === 'create' && env.OMO_PHASE1_SIMULATION_CREATE_ENABLED !== 'true') {
        return failure(403, '模拟订单创建已关闭');
      }

      const ids = batchReferences(batchId);
      const tripReference = tx.collection('trips').doc(ids.orderId);
      const trip = await readDoc(tripReference);
      if (!trip) {
        if (action === 'read') return success(null);
        if (action === 'cancel') return failure(404, '未找到本批模拟订单');
        return createTrip(tx, ids, identity, batchId, now);
      }
      if (!matchesTrip(trip, ids, identity, batchId)) return conflict();
      const runtime = await readDoc(tx.collection('trip_runtime').doc(ids.runtimeId));
      if (!matchesRuntime(runtime, ids, identity, batchId)) return conflict();
      if (trip.status === 'cancelled') return action === 'create' ? failure(409, '本批模拟订单已取消') : success(trip);

      const vehicleReference = tx.collection('vehicles').doc(VEHICLE_ID);
      const vehicle = await readDoc(vehicleReference);
      if (!matchesVehicle(vehicle) || vehicle.status !== 'active' || vehicle.activeOrderId !== ids.orderId) return conflict();
      if (action !== 'cancel') return success(trip);

      const date = new Date(now);
      const cancelled = { status: 'cancelled', cancelTime: date, endTime: date, endAt: date, updateTime: date };
      await updateDocument(tripReference, cancelled);
      await updateDocument(vehicleReference, { status: 'available', activeOrderId: null, updateTime: date });
      return success({ ...trip, ...cancelled });
    });
  } catch {
    return failure(503, '模拟订单服务暂不可用，请刷新状态后重试');
  }
}

module.exports = { runPhaseOneSimulation, accountContext, authorize, readDoc, batchReferences, insertDocument, updateDocument, matchesVehicle };
