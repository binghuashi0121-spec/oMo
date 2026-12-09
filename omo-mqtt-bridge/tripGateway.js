const { createHash } = require('node:crypto');
const { readTripBilling } = require('./tripBilling');
const { signedIdentityMatches } = require('./paymentIdentity');
const { runTransaction } = require('./transactionDb');

const { requireCloudBaseIdentity } = require('./cloudbaseIdentity');
const { PHASE_ONE_SIM_ID, simulationVehicleId, simulationEnabled } = require('./stagingSimulation');

const POSITION_STALE_MS = 60 * 1000;
const POSITION_FUTURE_TOLERANCE_MS = 5 * 1000;

const { PRICING_VERSION, PARKING_FREE_MINUTES, PARKING_UNIT_PRICE, PARKING_UNIT_MINUTES, parkingCharges } = require('./tripPricing');
const DRIVE_UNIT_PRICE = 0.5;
const BASE_PRICE = 10;
const BASE_KM = 1.5;
const EXTRA_PRICE_PER_KM = 5;
const DEPOSIT_AMOUNT = 200;

function buildOrderNo(now = Date.now()) {
  return `OM${now}${Math.floor(Math.random() * 1000).toString().padStart(3, '0')}`;
}

function sendApi(res, httpStatus, payload) {
  res.status(httpStatus).json(payload);
}

function ok(res, requestId, msg, data) {
  sendApi(res, 200, {
    code: 0,
    msg: msg || 'ok',
    data: data == null ? null : data,
    requestId
  });
}

function fail(res, requestId, code, msg, httpStatus = 400, data = null) {
  sendApi(res, httpStatus, {
    code,
    msg,
    data,
    requestId
  });
}

function requireOpenId(req, res) {
  const identity = requireCloudBaseIdentity(req, res, fail);
  return identity ? identity.openid : null;
}

function isDocumentNotExistError(err) {
  const message = String((err && (err.errMsg || err.message)) || '');
  return message.includes('document not exist');
}

function getTimestamp(value) {
  if (!value) return 0;
  if (value instanceof Date) return value.getTime();
  const numeric = Number(value);
  if (Number.isFinite(numeric)) return numeric;
  if (value && typeof value === 'object') {
    if (value.$date) {
      const dateValue = new Date(value.$date).getTime();
      return Number.isFinite(dateValue) ? dateValue : 0;
    }
    if (value._seconds) {
      const second = Number(value._seconds);
      const nano = Number(value._nanoseconds || 0);
      if (Number.isFinite(second)) return second * 1000 + Math.floor(nano / 1e6);
    }
  }
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

function getDate(value) {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function sortTripsByLatest(trips) {
  if (!Array.isArray(trips)) return [];
  return trips.slice().sort((a, b) => {
    const aTime = Math.max(
      getTimestamp(a.waitStartTime),
      getTimestamp(a.startTime),
      getTimestamp(a.endTime),
      getTimestamp(a.updateTime),
      getTimestamp(a.createTime)
    );
    const bTime = Math.max(
      getTimestamp(b.waitStartTime),
      getTimestamp(b.startTime),
      getTimestamp(b.endTime),
      getTimestamp(b.updateTime),
      getTimestamp(b.createTime)
    );
    return bTime - aTime;
  });
}

function getSingleDoc(result) {
  if (Array.isArray(result?.data)) {
    return result.data.length > 0 ? result.data[0] : null;
  }

  return result && result.data && typeof result.data === 'object'
    ? result.data
    : null;
}

function formatTripData(trip) {
  if (!trip) return null;
  return {
    tripId: trip._id,
    orderNo: trip.orderNo || '',
    runtimeId: trip.runtimeId || '',
    vehicleId: trip.vehicleId || '',
    ugvID: trip.ugvID || trip.vehicleId || '',
    status: trip.status || '',
    startTime: trip.startTime || null,
    waitStartTime: trip.waitStartTime || null,
    endTime: trip.endTime || null,
    distance: Number(trip.distance || 0),
    cost: Number(trip.cost || 0),
    payStatus: trip.payStatus || '',
    paymentProvider: trip.paymentProvider || 'demo',
    paymentId: trip.paymentId || '',
    settleId: trip.settleId || ''
  };
}

function getStatusInfo(vehicle) {
  if (vehicle && vehicle.statusInfo && typeof vehicle.statusInfo === 'object') {
    return vehicle.statusInfo;
  }
  return vehicle && vehicle.status && typeof vehicle.status === 'object' ? vehicle.status : {};
}

function getLatestStatus(vehicle) {
  const latestPayload =
    vehicle && vehicle.latestPayload && typeof vehicle.latestPayload === 'object'
      ? vehicle.latestPayload
      : {};

  return latestPayload && latestPayload.payload && typeof latestPayload.payload === 'object'
    ? latestPayload.payload
    : {};
}

function getVehicleRuntimeStatus(vehicle) {
  const statusInfo = getStatusInfo(vehicle);
  const latestStatus = getLatestStatus(vehicle);
  const businessStatus = typeof vehicle?.status === 'string' ? vehicle.status : '';
  return statusInfo.status || latestStatus.status || businessStatus || '';
}

function getVehicleAvailabilityStatus(vehicle) {
  if (vehicle?.paymentHold) return 'maintenance';
  if (vehicle?.activeReservationId) return 'reserved';
  if (vehicle?.activeOrderId) return 'active';
  const businessStatus = typeof vehicle?.status === 'string' ? vehicle.status : '';
  const runtimeStatus = getVehicleRuntimeStatus(vehicle);
  if (runtimeStatus === 'available' || runtimeStatus === 'online') return 'available';
  if (runtimeStatus === 'faulty' || runtimeStatus === 'maintenance' || runtimeStatus === 'in_use' || runtimeStatus === 'active') {
    return runtimeStatus;
  }
  if (runtimeStatus === 'offline') return 'offline';
  return 'available';
}

function getVehicleCoordinates(vehicle) {
  const statusInfo = getStatusInfo(vehicle);
  const latestStatus = getLatestStatus(vehicle);
  const lat = Number(vehicle?.lat ?? vehicle?.latitude ?? statusInfo.latitude ?? latestStatus.latitude);
  const lng = Number(vehicle?.lng ?? vehicle?.longitude ?? statusInfo.longitude ?? latestStatus.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return null;
  return { lat, lng, latitude: lat, longitude: lng };
}

function getVehicleReportAt(vehicle) {
  const statusInfo = getStatusInfo(vehicle);
  const latestStatus = getLatestStatus(vehicle);
  return getTimestamp(vehicle?.lastReportAt ?? statusInfo.timestamp ?? vehicle?.latestPayload?.header?.timestamp ?? latestStatus.timestamp ?? 0);
}

function getVehicleAgeMs(vehicle, now = Date.now()) {
  const reportAt = getVehicleReportAt(vehicle);
  if (!Number.isFinite(reportAt) || reportAt <= 0) return Number.POSITIVE_INFINITY;
  const ageMs = now - reportAt;
  if (ageMs < 0 && Math.abs(ageMs) <= POSITION_FUTURE_TOLERANCE_MS) {
    return 0;
  }
  return ageMs;
}

function isVehicleTelemetryFresh(vehicle, maxAgeMs = POSITION_STALE_MS, now = Date.now()) {
  const ageMs = getVehicleAgeMs(vehicle, now);
  return Number.isFinite(ageMs) && ageMs >= 0 && ageMs <= maxAgeMs;
}

function getSafeDistanceMeters(distanceKm) {
  const numericDistance = Number(distanceKm);
  if (!Number.isFinite(numericDistance)) return 0;
  return numericDistance * 1000;
}

async function resolveVehicleReference(db, identity) {
  const normalizedIdentity = String(identity || '').trim();
  if (!normalizedIdentity) return null;

  const ugvRes = await db.collection('vehicles').where({ ugvID: normalizedIdentity }).limit(1).get();
  if (Array.isArray(ugvRes.data) && ugvRes.data.length > 0) {
    const vehicle = ugvRes.data[0];
    return { vehicle, vehicleDocId: vehicle._id, ugvID: vehicle.ugvID || normalizedIdentity };
  }

  try {
    const docRes = await db.collection('vehicles').doc(normalizedIdentity).get();
    const vehicle = getSingleDoc(docRes);
    if (!vehicle) return null;
    return { vehicle, vehicleDocId: vehicle._id || normalizedIdentity, ugvID: vehicle.ugvID || normalizedIdentity };
  } catch (err) {
    return null;
  }
}

function getInsertedDocId(result) {
  if (typeof result?.id === 'string' || typeof result?.id === 'number') {
    return result.id;
  }
  if (Array.isArray(result?.ids) && result.ids.length > 0) {
    return result.ids[0];
  }
  if (typeof result?._id === 'string' || typeof result?._id === 'number') {
    return result._id;
  }
  return '';
}

function formatCompletedTrip(trip) {
  return {
    tripId: trip._id,
    orderNo: trip.orderNo || trip._id,
    vehicleId: trip.vehicleId || '',
    ugvID: trip.ugvID || trip.vehicleId || '',
    vehicleModel: trip.vehicleModel || '',
    status: trip.status || '',
    payStatus: trip.payStatus || '',
    cost: Number(trip.cost || 0),
    distance: Number(trip.distance || 0),
    startTime: trip.startTime || null,
    endTime: trip.endTime || null,
    createTime: trip.createTime || null,
    updateTime: trip.updateTime || null
  };
}

function registerTripGatewayRoutes(app, deps) {
  const { db, withTimeout, dbQueryTimeoutMs, isMqttConnected, paymentService, paymentIdentity } = deps;
  const defaultScenicAreaId = String(deps.defaultScenicAreaId || 'tianmashan');
  const _ = db.command;

  async function listAvailableVehicles(req, res) {
    const requestId = req.requestId;
    const openid = requireOpenId(req, res);
    if (!openid) return;

    try {
      const collection = db.collection('vehicles');
      const vehicleScope = req.simulationVehicleScope;
      const query = await withTimeout(
        (vehicleScope ? collection.where({ ugvID: vehicleScope }) : collection).limit(500).get(),
        dbQueryTimeoutMs,
        'vehicles.available.get'
      );

      const now = Date.now();

      const vehicles = Array.isArray(query?.data) ? query.data : [];
      const evaluations = vehicles.map((vehicle) => {
        const availabilityStatus = getVehicleAvailabilityStatus(vehicle);
        const reportAt = getVehicleReportAt(vehicle);
        const ageMs = getVehicleAgeMs(vehicle, now);
        const coordinatesPresent = Boolean(getVehicleCoordinates(vehicle));
        const reasons = [];
        if (availabilityStatus !== 'available') reasons.push(`status:${availabilityStatus}`);
        if (!Number.isFinite(reportAt) || reportAt <= 0) reasons.push('timestamp_missing');
        else if (ageMs < 0) reasons.push('timestamp_in_future');
        else if (ageMs > POSITION_STALE_MS) reasons.push('timestamp_stale');
        if (!coordinatesPresent) reasons.push('coordinates_missing');
        return {
          vehicle,
          ugvID: String(vehicle?.ugvID || vehicle?._id || ''),
          availabilityStatus,
          runtimeStatus: getVehicleRuntimeStatus(vehicle),
          reportAt,
          ageMs: Number.isFinite(ageMs) ? ageMs : null,
          coordinatesPresent,
          included: reasons.length === 0,
          reasons
        };
      });

      const data = evaluations
        .filter((entry) => entry.included)
        .map((entry) => entry.vehicle)
        .sort((a, b) => getTimestamp(b.lastReportAt) - getTimestamp(a.lastReportAt));

      const stagingDiagnosticsEnabled = /(?:^|[-_])(dev|test|stage|staging)(?:[-_]|$)/i.test(
        String(process.env.TCB_ENV || '')
      );
      if (!stagingDiagnosticsEnabled) {
        ok(res, requestId, 'ok', data);
        return;
      }

      const debug = {
        evaluatedAt: now,
        freshnessWindowMs: POSITION_STALE_MS,
        totalVehicles: vehicles.length,
        includedVehicles: data.length,
        excludedVehicles: evaluations.length - data.length,
        vehicles: evaluations.slice(0, 50).map(({ vehicle, ...diagnostic }) => diagnostic)
      };
      console.info('[VEHICLES] availability diagnostics', { requestId, ...debug });
      sendApi(res, 200, { code: 0, msg: 'ok', data, debug, requestId });
    } catch (err) {
      if (err && err.code === 'DB_TIMEOUT') {
        fail(res, requestId, 'DB_TIMEOUT', 'Database query timeout', 504);
        return;
      }
      console.error('[TRIP] list vehicles error:', err);
      fail(res, requestId, 500, 'list vehicles failed', 500);
    }
  }

  async function getActiveTrip(req, res) {
    const requestId = req.requestId;
    const openid = requireOpenId(req, res);
    if (!openid) return;

    try {
      const result = await withTimeout(
        db.collection('trips').where({ openid, status: _.in(['waiting_pickup', 'active']) }).limit(20).get(),
        dbQueryTimeoutMs,
        'trips.active.get'
      );

      const list = sortTripsByLatest(result.data || []);
      const trip = list[0] || null;
      if (trip?.paymentProvider === 'wechat' && !signedIdentityMatches(req, paymentIdentity, openid)) return fail(res, requestId, 'PAYMENT_IDENTITY_REQUIRED', '支付身份已过期，请重新登录', 401);
      ok(res, requestId, trip ? 'found trip' : 'no active trip', trip ? formatTripData(trip) : null);
    } catch (err) {
      if (err && err.code === 'DB_TIMEOUT') {
        fail(res, requestId, 'DB_TIMEOUT', 'Database query timeout', 504);
        return;
      }
      console.error('[TRIP] get active trip error:', err);
      fail(res, requestId, 500, 'checkActiveTrip failed', 500);
    }
  }

  async function unlockTrip(req, res) {
    const requestId = req.requestId;
    const openid = requireOpenId(req, res);
    if (!openid) return;

    const simId = simulationVehicleId();
    const simulationRequest = simulationEnabled() && String(req.body?.ugvID || req.body?.vehicleId || '') === simId;
    if (!simulationRequest) {
      fail(res, requestId, 'PAYMENT_REQUIRED', '请先完成服务端确认的微信支付', 409);
      return;
    }
    if (!simulationRequest && !isMqttConnected()) {
      fail(res, requestId, 'BRIDGE_MQTT_UNAVAILABLE', 'MQTT is not connected, please retry later', 503);
      return;
    }

    const vehicleIdentity = (req.body && (req.body.ugvID || req.body.vehicleId)) || '';
    if (!vehicleIdentity) {
      fail(res, requestId, 1001, 'missing vehicle id');
      return;
    }

    try {
      const activeTripRes = await withTimeout(
        db.collection('trips').where({ openid, status: _.in(['active', 'waiting_pickup']) }).limit(20).get(),
        dbQueryTimeoutMs,
        'trips.user-active.get'
      );

      const activeTrip = sortTripsByLatest(activeTripRes.data || [])[0] || null;
      if (activeTrip) {
        fail(res, requestId, 1002, 'you have unfinished trip', 200, formatTripData(activeTrip));
        return;
      }

      const resolvedVehicle = await resolveVehicleReference(db, vehicleIdentity);
      if (!resolvedVehicle || !resolvedVehicle.vehicle || !resolvedVehicle.vehicleDocId) {
        fail(res, requestId, 1003, 'vehicle not found');
        return;
      }

      const { vehicle, vehicleDocId, ugvID } = resolvedVehicle;
      const vehicleActiveTripByUgv = await db.collection('trips').where({ ugvID, status: _.in(['active', 'waiting_pickup']) }).limit(1).get();
      const vehicleActiveTripByDocId = await db.collection('trips').where({ vehicleId: vehicleDocId, status: _.in(['active', 'waiting_pickup']) }).limit(1).get();

      if ((vehicleActiveTripByUgv.data || []).length > 0 || (vehicleActiveTripByDocId.data || []).length > 0) {
        fail(res, requestId, 1005, 'vehicle already in use');
        return;
      }

      const runtimeStatus = getVehicleRuntimeStatus(vehicle);
      const availabilityStatus = getVehicleAvailabilityStatus(vehicle);
      if (runtimeStatus === 'faulty' || runtimeStatus === 'maintenance' || vehicle.faultCode) {
        fail(res, requestId, 1007, 'vehicle faulty');
        return;
      }

      if (!isVehicleTelemetryFresh(vehicle)) {
        fail(res, requestId, 'BRIDGE_VEHICLE_STATUS_STALE', 'vehicle status stale', 409, {
          reportAt: getVehicleReportAt(vehicle),
          now: Date.now(),
          staleMs: POSITION_STALE_MS
        });
        return;
      }

      if (availabilityStatus !== 'available') {
        fail(res, requestId, 1004, 'vehicle unavailable', 200, { status: availabilityStatus });
        return;
      }

      const orderNo = buildOrderNo();
      const result = await runTransaction(db, async (transaction) => {
        const ownerReference = transaction.collection('trip_runtime').doc('owner_' + createHash('sha256').update(openid).digest('hex'));
        let owner;
        try { owner = getSingleDoc(await ownerReference.get()); }
        catch (error) { if (!isDocumentNotExistError(error)) throw error; }
        if (owner?.activeTripId) {
          const existing = getSingleDoc(await transaction.collection('trips').doc(owner.activeTripId).get());
          if (existing && ['waiting_pickup', 'active'].includes(existing.status)) throw new Error('user_busy');
        }
        const latestVehicleRes = await transaction.collection('vehicles').doc(vehicleDocId).get();
        const latestVehicle = getSingleDoc(latestVehicleRes);
        if (!latestVehicle) throw new Error('vehicle_not_found');

        const latestAvailabilityStatus = getVehicleAvailabilityStatus(latestVehicle);
        if (latestAvailabilityStatus !== 'available') throw new Error('vehicle_busy');

        if (!isVehicleTelemetryFresh(latestVehicle)) throw new Error('vehicle_stale');
        const latestStatusInfo = getStatusInfo(latestVehicle);
        const latestStatus = getLatestStatus(latestVehicle);
        const scenicAreaId = String(latestVehicle.scenicAreaId || defaultScenicAreaId);
        const vehicleModel =
          latestVehicle.model ||
          latestStatusInfo.model ||
          latestStatus.model ||
          'oMo_Standard';

        await transaction.collection('vehicles').doc(vehicleDocId).update({
          status: 'active',
          lastUsedTime: db.serverDate(),
          updateTime: db.serverDate()
        });

        const tripRes = await transaction.collection('trips').add({
          scenicAreaId,
          orderNo,
          simulation: latestVehicle.simulation === true && ugvID === simId,
          ...(ugvID === PHASE_ONE_SIM_ID ? { isDemo: true } : {}),
          openid,
          vehicleId: vehicleDocId,
          vehicleNo: ugvID,
          vehicleModel,
          startTime: null,
          waitStartTime: db.serverDate(),
          status: 'waiting_pickup',
          startAt: null,
          startLocation: {
            lat: latestVehicle.lat,
            lng: latestVehicle.lng
          },
          cost: 0,
          originalAmountCents: 0,
          effectiveAmountCents: 0,
          distance: 0,
          distanceKm: 0,
          durationMinutes: 0,
          payStatus: 'unpaid',
          runtimeId: null,
          settleId: null,
          ugvID,
          createTime: db.serverDate(),
          createdAt: db.serverDate(),
          updateTime: db.serverDate()
        });

        const tripId = getInsertedDocId(tripRes);
        if (!tripId) throw new Error('trip_insert_failed');
        const runtimeRes = await transaction.collection('trip_runtime').add({
          scenicAreaId,
          tripId,
          vehicleId: vehicleDocId,
          ugvID,
          openid,
          distanceMetersRaw: 0,
          isTempParking: false,
          parkingSessions: [],
          lastUpdateAt: db.serverDate(),
          createTime: db.serverDate(),
          updateTime: db.serverDate()
        });

        const runtimeId = getInsertedDocId(runtimeRes);
        if (!runtimeId) throw new Error('runtime_insert_failed');
        await transaction.collection('trips').doc(tripId).update({
          runtimeId,
          updateTime: db.serverDate()
        });
        await transaction.collection('vehicles').doc(vehicleDocId).update({
          activeOrderId: tripId,
          updateTime: db.serverDate()
        });

        await ownerReference.set({ kind: 'active_user', activeTripId: tripId });
        return { tripId, orderNo, runtimeId, vehicleId: vehicleDocId, ugvID, scenicAreaId };
      });

      ok(res, requestId, 'unlock success', result);
    } catch (err) {
      if (err.message === 'user_busy') {
        return fail(res, requestId, 1002, 'you have unfinished trip', 409);
      }
      if (err.message === 'vehicle_busy') {
        fail(res, requestId, 1005, 'vehicle already in use');
        return;
      }
      if (err.message === 'vehicle_stale') {
        fail(res, requestId, 'BRIDGE_VEHICLE_STATUS_STALE', 'vehicle status stale', 409, {
          staleMs: POSITION_STALE_MS
        });
        return;
      }
      if (err.message === 'vehicle_not_found') {
        fail(res, requestId, 1003, 'vehicle not found');
        return;
      }
      if (isDocumentNotExistError(err)) {
        fail(res, requestId, 1003, 'vehicle not found');
        return;
      }

      const reason = String((err && (err.errMsg || err.message)) || 'unknown error');
      console.error('[TRIP] unlock error:', { requestId, openid, vehicleIdentity, reason, err });
      fail(res, requestId, 500, 'unlock failed', 500);
    }
  }
  async function startTrip(req, res) {
    const requestId = req.requestId;
    const openid = requireOpenId(req, res);
    if (!openid) return;

    const tripId = req.body && req.body.tripId;
    if (!tripId) {
      fail(res, requestId, 1001, 'missing tripId');
      return;
    }

    try {
      const tripRes = await db.collection('trips').doc(tripId).get();
      const trip = getSingleDoc(tripRes);

      if (trip?.paymentProvider === 'wechat') {
        if (!signedIdentityMatches(req, paymentIdentity, openid)) return fail(res, requestId, 'PAYMENT_IDENTITY_REQUIRED', '支付身份已过期，请重新登录', 401);
        try { return ok(res, requestId, 'ok', await paymentService.startTrip(tripId, openid)); }
        catch (err) { return fail(res, requestId, err.code || 'PAYMENT_UNAVAILABLE', err.code ? err.message : '支付服务暂不可用', 409); }
      }
      if (!trip) {
        fail(res, requestId, 1002, 'trip not found');
        return;
      }
      if (trip.openid !== openid) {
        fail(res, requestId, 1003, 'forbidden');
        return;
      }

      const result = await runTransaction(db, async transaction => {
        const latest = getSingleDoc(await transaction.collection('trips').doc(tripId).get());
        if (!latest || latest.openid !== openid) throw new Error('forbidden');
        if (latest.status === 'active' && latest.startTime) return { tripId, startTime: getTimestamp(latest.startTime) };
        if (latest.status !== 'waiting_pickup') throw new Error('trip status not allowed');
        const now = Date.now();
        await transaction.collection('trips').doc(tripId).update({ status: 'active', startTime: new Date(now), startAt: new Date(now), updateTime: db.serverDate() });
        return { tripId, startTime: now };
      });
      ok(res, requestId, 'start success', result);
    } catch (err) {
      if (isDocumentNotExistError(err)) {
        fail(res, requestId, 1002, 'trip not found');
        return;
      }
      console.error('[TRIP] start error:', err);
      fail(res, requestId, 500, 'startTrip failed', 500);
    }
  }

  async function updateTripRuntime(req, res) {
    const requestId = req.requestId;
    const openid = requireOpenId(req, res);
    if (!openid) return;

    const { runtimeId, distanceIncrement, location, parkingAction } = req.body || {};
    if (!runtimeId) {
      fail(res, requestId, 1001, 'missing runtimeId');
      return;
    }

    try {
      let runtimeDoc;
      try {
        runtimeDoc = await db.collection('trip_runtime').doc(runtimeId).get();
      } catch (e) {
        if (isDocumentNotExistError(e)) {
          fail(res, requestId, 1002, 'runtime not found');
          return;
        }
        throw e;
      }

      const runtime = getSingleDoc(runtimeDoc);
      if (!runtime) {
        fail(res, requestId, 1002, 'runtime not found');
        return;
      }

      if (runtime.paymentProvider === 'wechat') {
        if (!signedIdentityMatches(req, paymentIdentity, openid)) return fail(res, requestId, 'PAYMENT_IDENTITY_REQUIRED', '支付身份已过期，请重新登录', 401);
        try { return ok(res, requestId, 'ok', await paymentService.updateRuntime(runtimeId, openid, parkingAction)); }
        catch (err) { return fail(res, requestId, err.code || 'PAYMENT_UNAVAILABLE', err.code ? err.message : '支付服务暂不可用', 409); }
      }
      const operationId = req.body.operationId;
      if (operationId !== undefined && (typeof operationId !== 'string' || !/^[a-zA-Z0-9_-]{8,128}$/.test(operationId))) {
        return fail(res, requestId, 'INVALID_OPERATION_ID', '运行请求标识无效');
      }
      if (parkingAction && !['start', 'end'].includes(parkingAction)) return fail(res, requestId, 'INVALID_PARKING_ACTION', '停车操作无效');
      const numericDistanceIncrement = distanceIncrement === undefined ? 0 : Number(distanceIncrement);
      if (!Number.isFinite(numericDistanceIncrement) || numericDistanceIncrement < 0) return fail(res, requestId, 'INVALID_DISTANCE', '里程无效');
      const point = location ? { lat: Number(location.lat ?? location.latitude), lng: Number(location.lng ?? location.longitude) } : null;
      if (point && (!Number.isFinite(point.lat) || !Number.isFinite(point.lng) || Math.abs(point.lat) > 90 || Math.abs(point.lng) > 180)) return fail(res, requestId, 'INVALID_LOCATION', '坐标无效');
      const fingerprint = JSON.stringify({ distanceIncrement: numericDistanceIncrement, location: point, parkingAction: parkingAction || null });
      const result = await runTransaction(db, async transaction => {
        const reference = transaction.collection('trip_runtime').doc(runtimeId);
        const current = getSingleDoc(await reference.get());
        if (!current?.tripId || (current.openid && current.openid !== openid)) throw new Error('forbidden');
        const trip = getSingleDoc(await transaction.collection('trips').doc(current.tripId).get());
        if (!trip || trip.openid !== openid) throw new Error('forbidden');
        let receipt;
        if (operationId) {
          receipt = transaction.collection('trip_runtime').doc('op_' + createHash('sha256').update(runtimeId + ':' + operationId).digest('hex'));
          let previous;
          try { previous = getSingleDoc(await receipt.get()); }
          catch (error) { if (!isDocumentNotExistError(error)) throw error; }
          if (previous) {
            if (previous.fingerprint !== fingerprint) throw new Error('operation conflict');
            return { distanceMetersRaw: Number(current.distanceMetersRaw) || 0, duplicate: true };
          }
        }
        if (trip.status !== 'active') throw new Error('trip status not allowed');
        const now = new Date();
        const sessions = Array.isArray(current.parkingSessions) ? current.parkingSessions.map(item => ({ ...item })) : [];
        let parked = Boolean(current.isTempParking);
        if (parkingAction === 'start' && !parked) {
          sessions.push({ startAt: now, endAt: null, durationSec: 0, fee: 0 });
          parked = true;
        }
        if (parkingAction === 'end' && parked) {
          const session = sessions[sessions.length - 1];
          if (session && !session.endAt) session.endAt = now;
          parked = false;
        }
        const meters = (Number(current.distanceMetersRaw) || 0) + numericDistanceIncrement;
        const updated = { ...current, distanceMetersRaw: meters, isTempParking: parked, parkingSessions: sessions, lastUpdateAt: now, updateTime: now };
        if (point) updated.lastLocation = point;
        delete updated._id;
        await reference.set(updated);
        if (receipt) await receipt.set({ kind: 'runtime_operation', runtimeId, fingerprint, createdAt: now });
        return { distanceMetersRaw: meters, duplicate: false };
      });
      ok(res, requestId, 'runtime updated', result);
    } catch (err) {
      if (err.message === 'forbidden') return fail(res, requestId, 1003, 'forbidden', 403);
      if (['operation conflict', 'trip status not allowed'].includes(err.message)) return fail(res, requestId, 'RUNTIME_CONFLICT', err.message, 409);
      console.error('[TRIP] runtime update error:', err);
      fail(res, requestId, 500, 'runtime update failed', 500);
    }
  }

  async function endTrip(req, res) {
    const requestId = req.requestId;
    const openid = requireOpenId(req, res);
    if (!openid) return;

    const { tripId, distance } = req.body || {};
    if (!tripId) {
      fail(res, requestId, 1001, 'missing tripId');
      return;
    }

    try {
      const tripRes = await db.collection('trips').doc(tripId).get();
      const trip = getSingleDoc(tripRes);

      if (trip?.paymentProvider === 'wechat') {
        if (!signedIdentityMatches(req, paymentIdentity, openid)) return fail(res, requestId, 'PAYMENT_IDENTITY_REQUIRED', '支付身份已过期，请重新登录', 401);
        try { return ok(res, requestId, 'ok', await paymentService.endTrip(tripId, openid)); }
        catch (err) { return fail(res, requestId, err.code || 'PAYMENT_UNAVAILABLE', err.code ? err.message : '支付服务暂不可用', 409); }
      }
      if (!trip) {
        fail(res, requestId, 1002, 'trip not found');
        return;
      }
      if (trip.openid !== openid) return fail(res, requestId, 1004, 'forbidden', 403);
      if (!(simulationEnabled() && trip.simulation === true && trip.ugvID === simulationVehicleId()) && !isMqttConnected()) {
        return fail(res, requestId, 'BRIDGE_MQTT_UNAVAILABLE', 'MQTT is not connected, please retry later', 503);
      }
      const result = await runTransaction(db, async transaction => {
        const trip = getSingleDoc(await transaction.collection('trips').doc(tripId).get());
        if (!trip || trip.openid !== openid) throw new Error('forbidden');
        if (trip.status === 'completed' && trip.settleId) {
          return { tripId, settleId: trip.settleId, totalFee: Number(trip.cost), endLocation: trip.endLocation, endLocationSource: trip.endLocationSource, endLocationReportAt: trip.endLocationReportAt };
        }
        if (trip.status !== 'active') throw new Error('trip status not allowed');
        const runtimeData = trip.runtimeId ? getSingleDoc(await transaction.collection('trip_runtime').doc(trip.runtimeId).get()) : null;
        const vehicleDoc = getSingleDoc(await transaction.collection('vehicles').doc(trip.vehicleId || trip.ugvID).get());
        if (!vehicleDoc || (vehicleDoc.activeOrderId && vehicleDoc.activeOrderId !== tripId)) throw new Error('vehicle ownership changed');
        const coordinates = getVehicleCoordinates(vehicleDoc);
        const reportAt = getVehicleReportAt(vehicleDoc);
        const ageMs = reportAt > 0 ? Date.now() - reportAt : Infinity;
        if (!coordinates || !Number.isFinite(ageMs) || ageMs > POSITION_STALE_MS || ageMs < -POSITION_FUTURE_TOLERANCE_MS) throw new Error('vehicle position stale');
        const distanceMeters =
          runtimeData && Number.isFinite(Number(runtimeData.distanceMetersRaw))
            ? Number(runtimeData.distanceMetersRaw)
            : getSafeDistanceMeters(distance);
        const distanceKm = distanceMeters / 1000;
  
        const startTime = getDate(trip.startTime);
        const endTime = new Date();
        const totalDurationMs = startTime ? Math.max(0, endTime.getTime() - startTime.getTime()) : 0;
        const totalMinutes = Math.ceil(totalDurationMs / 1000 / 60);
  
        const parking = parkingCharges(runtimeData, endTime);
        const parkingBlocks = parking.blocks;
        const parkingFeeAmount = parking.amount;
        // Match the page: total trip time remains billable during parking.
        const timeFeeAmount = totalMinutes * DRIVE_UNIT_PRICE;
  
        let distanceFeeAmount = 0;
        if (distanceKm <= BASE_KM) {
          distanceFeeAmount = BASE_PRICE;
        } else {
          const extraKm = distanceKm - BASE_KM;
          const extraUnits = Math.ceil(extraKm);
          distanceFeeAmount = BASE_PRICE + extraUnits * EXTRA_PRICE_PER_KM;
        }
  
        const totalFee = timeFeeAmount + distanceFeeAmount + parkingFeeAmount;
        const refundAmount = parseFloat(Math.max(0, DEPOSIT_AMOUNT - totalFee).toFixed(2));
        const extraPayAmount = parseFloat(Math.max(0, totalFee - DEPOSIT_AMOUNT).toFixed(2));
        const paymentStatus = extraPayAmount > 0 ? 'pending' : 'paid';
        const settlementStatus = refundAmount > 0 ? 'refunded' : (extraPayAmount > 0 ? 'pending_payment' : 'completed');
        const settleRes = await transaction.collection('trip_settlements').add({
          scenicAreaId: trip.scenicAreaId || defaultScenicAreaId,
          tripId,
          orderId: tripId,
          orderNo: trip.orderNo || tripId,
          openid,
          vehicleId: trip.vehicleId,
          simulation: trip.simulation === true,
          pricingVersion: PRICING_VERSION,
          depositAmount: DEPOSIT_AMOUNT,
          fee: {
            timeFee: {
              unitPrice: DRIVE_UNIT_PRICE,
              minutesRaw: totalDurationMs / 60000,
              minutesCeil: totalMinutes,
              amount: parseFloat(timeFeeAmount.toFixed(2))
            },
            distanceFee: {
              baseFee: BASE_PRICE,
              baseKm: BASE_KM,
              extraKmRaw: Math.max(0, distanceKm - BASE_KM),
              extraKmCeil: Math.ceil(Math.max(0, distanceKm - BASE_KM)),
              unitPrice: EXTRA_PRICE_PER_KM,
              amount: parseFloat(distanceFeeAmount.toFixed(2))
            },
            parkingFee: {
              unitPrice: PARKING_UNIT_PRICE,
              blockMin: PARKING_UNIT_MINUTES,
              freeMinutesPerSession: PARKING_FREE_MINUTES,
              minutesCeil: parking.minutes,
              billableMinutes: parking.billableMinutes,
              blocksRaw: parking.billableMinutes / PARKING_UNIT_MINUTES,
              blocksCeil: parkingBlocks,
              amount: parseFloat(parkingFeeAmount.toFixed(2))
            },
            total: parseFloat(totalFee.toFixed(2))
          },
          total: parseFloat(totalFee.toFixed(2)),
          originalAmountCents: Math.round(totalFee * 100),
          effectiveAmountCents: Math.round(totalFee * 100),
          paymentStatus: extraPayAmount > 0 ? 'demo_pending' : 'demo_paid',
          settlementStatus,
          refundAmount,
          extraPayAmount,
          refundTime: refundAmount > 0 ? db.serverDate() : null,
          createTime: db.serverDate(),
          settledAt: db.serverDate(),
          updateTime: db.serverDate()
        });
        const settleId = getInsertedDocId(settleRes);
        if (!settleId) throw new Error('settlement_insert_failed');
        const endLocation = {
          lat: coordinates.lat,
          lng: coordinates.lng,
          latitude: coordinates.lat,
          longitude: coordinates.lng
        };

        await transaction.collection('trips').doc(tripId).update({
          status: 'completed',
          endTime: db.serverDate(),
          endAt: db.serverDate(),
          endLocation,
          endLocationSource: 'mqtt-bridge',
          endLocationReportAt: reportAt,
          distance: parseFloat(distanceKm.toFixed(2)),
          distanceKm: parseFloat(distanceKm.toFixed(2)),
          durationMinutes: totalMinutes,
          cost: parseFloat(totalFee.toFixed(2)),
          originalAmountCents: Math.round(totalFee * 100),
          effectiveAmountCents: Math.round(totalFee * 100),
          settleId,
          payStatus: paymentStatus,
          updateTime: db.serverDate()
        });

        if (trip.vehicleId) {
          await transaction.collection('vehicles').doc(trip.vehicleId).update({
            status: 'available',
            activeOrderId: null,
            lat: coordinates.lat,
            lng: coordinates.lng,
            lastUsedTime: db.serverDate(),
            updateTime: db.serverDate()
          });
        }

        return {
          tripId,
          settleId,
          totalFee: Number(totalFee.toFixed(2)),
          endLocation,
          endLocationSource: 'mqtt-bridge',
          endLocationReportAt: reportAt
        };
      });

      ok(res, requestId, 'trip ended', result);
    } catch (err) {
      if (isDocumentNotExistError(err)) {
        fail(res, requestId, 1002, 'trip not found');
        return;
      }
      if (err.message === 'forbidden') return fail(res, requestId, 1004, 'forbidden', 403);
      if (['trip status not allowed', 'vehicle ownership changed', 'vehicle position stale'].includes(err.message)) return fail(res, requestId, 'TRIP_END_CONFLICT', err.message, 409);
      console.error('[TRIP] end error:', err);
      fail(res, requestId, 500, 'endTrip failed', 500);
    }
  }

  async function cancelTrip(req, res) {
    const requestId = req.requestId;
    const openid = requireOpenId(req, res);
    if (!openid) return;

    const { tripId } = req.body || {};
    if (!tripId) {
      fail(res, requestId, 1001, 'missing tripId');
      return;
    }

    try {
      const paymentTrip = getSingleDoc(await db.collection('trips').doc(tripId).get());
      if (paymentTrip?.paymentProvider === 'wechat') {
        if (!signedIdentityMatches(req, paymentIdentity, openid)) return fail(res, requestId, 'PAYMENT_IDENTITY_REQUIRED', '支付身份已过期，请重新登录', 401);
        try { return ok(res, requestId, 'ok', await paymentService.cancelTrip(tripId, openid)); }
        catch (err) { return fail(res, requestId, err.code || 'PAYMENT_UNAVAILABLE', err.code ? err.message : '支付服务暂不可用', 409); }
      }
      const result = await runTransaction(db, async (transaction) => {
        const tripRes = await transaction.collection('trips').doc(tripId).get();
        const trip = getSingleDoc(tripRes);

        if (!trip) throw new Error('trip_not_found');
        if (trip.openid !== openid) throw new Error('forbidden');
        if (trip.status === 'active') throw new Error('already_active');
        if (trip.status !== 'waiting_pickup') return { skipped: true };

        await transaction.collection('trips').doc(tripId).update({
          status: 'cancelled',
          cancelTime: db.serverDate(),
          endAt: db.serverDate(),
          updateTime: db.serverDate()
        });

        if (trip.vehicleId) {
          const vehicle = getSingleDoc(await transaction.collection('vehicles').doc(trip.vehicleId).get());
          if (vehicle?.activeOrderId === tripId) {
            await transaction.collection('vehicles').doc(trip.vehicleId).update({
              status: 'available', activeOrderId: null, updateTime: db.serverDate()
            });
          }
        }

        return { skipped: false };
      });

      if (result && result.skipped) {
        ok(res, requestId, 'trip already finished');
        return;
      }
      ok(res, requestId, 'cancelled');
    } catch (err) {
      if (err.message === 'trip_not_found') {
        fail(res, requestId, 1002, 'trip not found');
        return;
      }
      if (err.message === 'forbidden') {
        fail(res, requestId, 1003, 'forbidden');
        return;
      }
      if (err.message === 'already_active') {
        fail(res, requestId, 1004, 'trip already active');
        return;
      }
      console.error('[TRIP] cancel error:', err);
      fail(res, requestId, 500, 'cancelWaitingTrip failed', 500);
    }
  }

  async function listCompletedTrips(req, res) {
    const requestId = req.requestId;
    const openid = requireOpenId(req, res);
    if (!openid) return;

    const limit = Math.max(1, Math.min(200, Number(req.query.limit) || 50));

    try {
      const result = await withTimeout(
        db.collection('trips').where({ openid, status: 'completed' }).limit(limit).get(),
        dbQueryTimeoutMs,
        'trips.completed.get'
      );

      if ((result.data || []).some(trip => trip.paymentProvider === 'wechat') && !signedIdentityMatches(req, paymentIdentity, openid)) return fail(res, requestId, 'PAYMENT_IDENTITY_REQUIRED', '支付身份已过期，请重新登录', 401);
      const list = await Promise.all(sortTripsByLatest(result.data || []).map(async trip => ({ ...formatCompletedTrip(trip), billing: await readTripBilling(db, trip) })));
      ok(res, requestId, 'ok', list);
    } catch (err) {
      if (err && err.code === 'DB_TIMEOUT') {
        fail(res, requestId, 'DB_TIMEOUT', 'Database query timeout', 504);
        return;
      }
      console.error('[TRIP] list completed error:', err);
      fail(res, requestId, 500, 'list completed trips failed', 500);
    }
  }

  async function getTripDetail(req, res) {
    const requestId = req.requestId;
    const openid = requireOpenId(req, res);
    if (!openid) return;

    const tripId = req.query.tripId || req.body?.tripId;
    if (!tripId) {
      fail(res, requestId, 1001, 'missing tripId');
      return;
    }

    try {
      const tripRes = await withTimeout(
        db.collection('trips').doc(tripId).get(),
        dbQueryTimeoutMs,
        'trips.detail.get'
      );
      const trip = getSingleDoc(tripRes);
      if (trip?.paymentProvider === 'wechat' && !signedIdentityMatches(req, paymentIdentity, openid)) return fail(res, requestId, 'PAYMENT_IDENTITY_REQUIRED', '支付身份已过期，请重新登录', 401);
      if (!trip) {
        fail(res, requestId, 1002, 'trip not found');
        return;
      }
      if (trip.openid !== openid) {
        fail(res, requestId, 1003, 'forbidden');
        return;
      }

      let settlement = null;
      if (trip.settleId) {
        try {
          const settleRes = await withTimeout(
            db.collection('trip_settlements').doc(trip.settleId).get(),
            dbQueryTimeoutMs,
            'trip_settlements.detail.get'
          );
          settlement = getSingleDoc(settleRes);
        } catch (e) {
          settlement = null;
        }
      }

      let runtime = null;
      if (trip.runtimeId) {
        try {
          const runtimeRes = await withTimeout(
            db.collection('trip_runtime').doc(trip.runtimeId).get(),
            dbQueryTimeoutMs,
            'trip_runtime.detail.get'
          );
          runtime = getSingleDoc(runtimeRes);
        } catch (e) {
          runtime = null;
        }
      }

      ok(res, requestId, 'ok', {
        trip: {
          ...trip,
          tripId: trip._id
        },
        settlement,
        billing: await readTripBilling(db, trip, settlement),
        runtime
      });
    } catch (err) {
      if (err && err.code === 'DB_TIMEOUT') {
        fail(res, requestId, 'DB_TIMEOUT', 'Database query timeout', 504);
        return;
      }
      if (isDocumentNotExistError(err)) {
        fail(res, requestId, 1002, 'trip not found');
        return;
      }
      console.error('[TRIP] detail error:', err);
      fail(res, requestId, 500, 'get trip detail failed', 500);
    }
  }

  ['', '/mqtt'].forEach((prefix) => {
    app.get(`${prefix}/vehicles/available`, listAvailableVehicles);
    app.get(`${prefix}/trip/active`, getActiveTrip);
    app.post(`${prefix}/trip/unlock`, unlockTrip);
    app.post(`${prefix}/trip/start`, startTrip);
    app.post(`${prefix}/trip/runtime`, updateTripRuntime);
    app.post(`${prefix}/trip/end`, endTrip);
    app.post(`${prefix}/trip/cancel`, cancelTrip);
    app.get(`${prefix}/trips/completed`, listCompletedTrips);
    app.get(`${prefix}/trip/detail`, getTripDetail);
  });
}

module.exports = {
  registerTripGatewayRoutes
};
