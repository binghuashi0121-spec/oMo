const { runTransaction } = require('./transactionDb');
const { getTrustedCloudBaseIdentity } = require('./cloudbaseIdentity');
const { validateProtocolCommand } = require('./commandPolicy');
const { createVehicleSimulator } = require('./vehicleSimulatorCore');

const SIM_ID = 'OMO_SIM_0001';
const TEST_SITE_ID = 'staging-test-site';
const STAGING_ENV = 'omo-platform-staging-d5a30d0fd8f';
function simulationEnabled(env = process.env) {
  return env.TCB_ENV === STAGING_ENV && env.STAGING_SIMULATION_ENABLED !== 'false';
}
function single(result) {
  return Array.isArray(result?.data) ? result.data[0] : result?.data;
}

// Only this fixed vehicle is intercepted. No MQTT dependency or publish path.
function registerStagingSimulation(app, { db, toWgs84, toGcj02, env = process.env }) {
  app.use(async (req, res, next) => {
    const path = req.path.replace(/^\/mqtt(?=\/)/, '');
    const prepare = path === '/simulation/prepare';
    let id = req.body?.ugvID || req.query?.ugvID || req.body?.vehicleId;
    // Runtime/end requests identify the trip rather than the vehicle. Refresh
    // its simulated sample too, including after a long pause in the background.
    if (simulationEnabled(env) && ['/trip/start', '/trip/runtime', '/trip/end', '/trip/cancel'].includes(path)) {
      const identity = getTrustedCloudBaseIdentity(req);
      if (identity) {
        try {
          let tripId = req.body?.tripId;
          if (!tripId && req.body?.runtimeId) tripId = single(await db.collection('trip_runtime').doc(req.body.runtimeId).get())?.tripId;
          const trip = tripId ? single(await db.collection('trips').doc(tripId).get()) : null;
          if (trip?.simulation === true && trip.ugvID === SIM_ID && trip.openid === identity.openid) id = SIM_ID;
        } catch (error) {
          return res.status(503).json({ code: 'SIMULATION_UNAVAILABLE', msg: '订单查询暂不可用', data: null, requestId: req.requestId });
        }
      }
    }
    const relevant = prepare || path === '/vehicles/available' || id === SIM_ID;
    if (!relevant) return next();
    const reply = (status, code, msg, data = null) => res.status(status).json({ code, msg, data, requestId: req.requestId });
    if (!simulationEnabled(env)) {
      return prepare || id === SIM_ID ? reply(403, 'SIMULATION_DISABLED', '模拟车辆仅在指定测试环境可用') : next();
    }
    const identity = getTrustedCloudBaseIdentity(req);
    if (!identity) return reply(401, 'BRIDGE_AUTH_UNTRUSTED_IDENTITY', '请先登录');
    try {
      if (prepare && req.method !== 'POST') return reply(405, 'METHOD_NOT_ALLOWED', '使用 POST');
      const commandRequest = path === '/sendCommand' && id === SIM_ID;
      if (commandRequest) {
        if (req.method !== 'POST' || Object.hasOwn(req.body, 'topic') || Object.hasOwn(req.body, 'payload')) return reply(400, 'SIMULATION_INVALID_COMMAND', '不支持原始指令');
        const error = validateProtocolCommand(SIM_ID, req.body.messageType, req.body.command);
        if (error) return reply(400, 'SIMULATION_INVALID_COMMAND', error);
      }
      let preparedPoint;
      if (prepare) {
        const latitude = req.body?.latitude;
        const longitude = req.body?.longitude;
        if (typeof latitude !== 'number' || typeof longitude !== 'number' || !Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 85 || Math.abs(longitude) > 180 || (latitude === 0 && longitude === 0)) return reply(400, 'SIMULATION_INVALID_POSITION', '需要有效的手机 GCJ02 坐标');
        preparedPoint = toWgs84(latitude + 0.0003, longitude);
      }
      const result = await runTransaction(db, async tx => {
        const reference = tx.collection('vehicles').doc(SIM_ID);
        let vehicle;
        try { vehicle = single(await reference.get()); }
        catch (error) { if (!/document not exist|not found/i.test(error.message || error.errMsg || '')) throw error; }
        if (!vehicle && !prepare) return null;
        if (prepare && vehicle?.activeOrderId) throw Object.assign(new Error('模拟车辆已有未结束订单，请先恢复、取消或结束'), { httpStatus: 409 });
        if (commandRequest || (id === SIM_ID && path === '/vehicleStatus')) {
          if (!vehicle?.activeOrderId) throw Object.assign(new Error('模拟车辆没有活动订单'), { httpStatus: 403 });
          const trip = single(await tx.collection('trips').doc(vehicle.activeOrderId).get());
          if (!trip || trip.openid !== identity.openid || !['active', 'waiting_pickup'].includes(trip.status)) throw Object.assign(new Error('车辆不属于当前用户活动订单'), { httpStatus: 403 });
          if (commandRequest && (req.body.messageType === 'ugvSetMove' || (req.body.messageType === 'ugvSetMode' && Number(req.body.command.mode) === 1))) {
            const runtime = trip.runtimeId ? single(await tx.collection('trip_runtime').doc(trip.runtimeId).get()) : null;
            if (trip.status !== 'active' || runtime?.isTempParking) throw Object.assign(new Error('请先上车并结束临时停车'), { httpStatus: 409 });
          }
        }
        const now = Date.now();
        if (prepare) {
          const siteReference = tx.collection('scenic_areas').doc(TEST_SITE_ID);
          let site;
          try { site = single(await siteReference.get()); }
          catch (error) { if (!/document not exist|not found/i.test(error.message || error.errMsg || '')) throw error; }
          const saved = {
            ...site, name: '测试场地', shortName: '测试场地', status: 'active', isDemo: true,
            centerGcj02: { latitude: req.body.latitude, longitude: req.body.longitude }, zoom: site?.zoom || 18,
            routeGeoJson: site?.routeGeoJson || { type: 'FeatureCollection', features: [] },
            createdAt: site?.createdAt || now, updatedAt: now
          };
          delete saved._id;
          await siteReference.set(saved);
        }
        const simulator = createVehicleSimulator(SIM_ID, prepare ? {
          state: { latitude: preparedPoint.latitude, longitude: preparedPoint.longitude }, lastTickAt: now
        } : vehicle.simulationRuntime);
        simulator.tick(now);
        if (['/trip/end', '/trip/cancel'].includes(path) || (path === '/trip/runtime' && req.body?.parkingAction === 'start')) {
          simulator.receive({ header: { messageType: 'ugvSetMode', messageNo: `stop-${now}` }, payload: { ugvID: SIM_ID, mode: 3, speedMode: 1 } }, now);
        }
        let response = null;
        let messageNo = null;
        if (commandRequest) {
          messageNo = `sim-${now}-${Math.random().toString(36).slice(2, 9)}`;
          response = simulator.receive({ header: { messageNo, messageType: req.body.messageType }, payload: req.body.command }, now);
          response.payload.requestMessageNo = messageNo;
        }
        const packet = simulator.telemetry(now);
        const display = toGcj02(packet.payload.latitude, packet.payload.longitude);
        // Keep a single virtual pickup for the lifetime of this simulated scene.
        // Existing v020 scenes are migrated from their initial nearby position.
        const pickupWgs84 = prepare ? toWgs84(req.body.latitude, req.body.longitude)
          : vehicle.simulationPickup?.wgs84 || { latitude: packet.payload.latitude - 0.0003, longitude: packet.payload.longitude };
        const pickupGcj02 = prepare ? { latitude: req.body.latitude, longitude: req.body.longitude }
          : vehicle.simulationPickup?.gcj02 || toGcj02(pickupWgs84.latitude, pickupWgs84.longitude);
        const statusInfo = { ...packet.payload, latitude: display.latitude, longitude: display.longitude, timestamp: now, coordSystem: 'gcj02', telemetrySpeedUnit: 'mps' };
        const updated = {
          simulation: true, simulationPickup: { gcj02: pickupGcj02, wgs84: pickupWgs84 }, simulationRuntime: simulator.snapshot(), ugvID: SIM_ID,
          model: 'oMo 模拟车辆', scenicAreaId: prepare ? TEST_SITE_ID : (vehicle?.scenicAreaId || TEST_SITE_ID),
          battery: packet.payload.electiricQuantity, batteryPercent: packet.payload.electiricQuantity,
          lat: display.latitude, lng: display.longitude, latitude: display.latitude, longitude: display.longitude,
          positionGcj02: { latitude: display.latitude, longitude: display.longitude },
          positionWgs84: { latitude: packet.payload.latitude, longitude: packet.payload.longitude },
          sourceCoordSystem: 'wgs84', coordSystem: 'gcj02', telemetrySpeedUnit: 'mps',
          speed: packet.payload.speed, speedKph: packet.payload.speed * 3.6,
          statusInfo, latestPayload: { ...packet, payload: statusInfo },
          lastReportAt: now, updatedAt: now, heartbeatAt: new Date(now).toISOString()
        };
        if (prepare) Object.assign(updated, { status: 'available', activeOrderId: null, createdAt: vehicle?.createdAt || now });
        if (response) Object.assign(updated, { latestResponse: response, latestResponseAt: now });
        // CloudBase transaction update flattens nested objects server-side;
        // null destination -> coordinate fields fails. Replace the document
        // under the same transaction, preserving unrelated vehicle fields.
        const stored = { ...vehicle, ...updated };
        delete stored._id;
        await reference.set(stored);
        return { vehicle: { ...vehicle, ...updated, _id: SIM_ID }, response, messageNo };
      });
      if (prepare) return reply(200, 0, '模拟车辆已准备', { ugvID: SIM_ID });
      if (commandRequest) return result ? reply(result.response.payload.ret_code === 0 ? 200 : 409, result.response.payload.ret_code, result.response.payload.ret_msg, { ugvID: SIM_ID, simulation: true, messageNo: result.messageNo, commandMessageNo: result.messageNo }) : reply(404, 404, '请先准备模拟车辆');
      if (path === '/vehicleStatus' && id === SIM_ID) return result ? reply(200, 0, 'ok', result.vehicle) : reply(404, 404, '请先准备模拟车辆');
      return next();
    } catch (error) {
      console.warn('[SIMULATION] request failed', { requestId: req.requestId, message: error.message });
      return reply(error.httpStatus || 503, 'SIMULATION_UNAVAILABLE', error.httpStatus ? error.message : '模拟车辆暂不可用，请重试');
    }
  });
}

module.exports = { SIM_ID, TEST_SITE_ID, STAGING_ENV, simulationEnabled, registerStagingSimulation };
