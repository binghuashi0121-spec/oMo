const { runTransaction } = require('./transactionDb');
try {
  require('dotenv').config();
} catch (e) {}

const express = require('express');
const mqtt = require('mqtt');
const cloudbase = require('@cloudbase/node-sdk');
const { registerTripGatewayRoutes } = require('./tripGateway');
const { createWechatPayProvider } = require('./wechatPayProvider');
const { createPaymentService } = require('./paymentService');
const { registerPaymentGateway } = require('./paymentGateway');
const { createPaymentIdentityVerifier, signedIdentityMatches } = require('./paymentIdentity');
const { getTrustedCloudBaseIdentity } = require('./cloudbaseIdentity');
const { validateProtocolCommand, getTripVehicleIdentity } = require('./commandPolicy');
const { PLATFORM_COMMAND_QOS, buildPlatformCommandEnvelope } = require('./protocolEnvelope');
const { speedToKph, acceptSampleTimestamp } = require('./telemetryPolicy');
const { stagingInstanceClientId } = require('./mqttClientIdentity');
const { registerStagingSimulation } = require('./stagingSimulation');
const { resolveMqttRuntimeConfig, isCommandRuntimeEnabled, getCommandRuntimeBlockedReasons } = require('./mqttRuntimePolicy');

const app = express();
app.use(express.json({ limit: '64kb', verify: (req, res, buffer) => { req.rawBody = Buffer.from(buffer); } }));

const PORT = Number(process.env.PORT || 3000);
const TCB_ENV = process.env.TCB_ENV;
const CLOUDBASE_APIKEY = String(process.env.CLOUDBASE_APIKEY || '').trim();
const TENCENTCLOUD_SECRETID = process.env.TENCENTCLOUD_SECRETID || '';
const TENCENTCLOUD_SECRETKEY = process.env.TENCENTCLOUD_SECRETKEY || '';
const TCB_TIMEOUT_MS = Number(process.env.TCB_TIMEOUT_MS || 10000);
const DB_QUERY_TIMEOUT_MS = Number(process.env.DB_QUERY_TIMEOUT_MS || 8000);
const VEHICLE_STATUS_STALE_MS = Number(process.env.VEHICLE_STATUS_STALE_MS || 60 * 1000);
const VEHICLE_STATUS_FUTURE_TOLERANCE_MS = Number(process.env.VEHICLE_STATUS_FUTURE_TOLERANCE_MS || 5 * 1000);
const TCB_DISABLE_METADATA_PROBE = process.env.TCB_DISABLE_METADATA_PROBE !== 'false';
const CLOUDBASE_RUNTIME_AUTH = process.env.CLOUDBASE_RUNTIME_AUTH === 'true';
const DEFAULT_SCENIC_AREA_ID = /^[A-Za-z0-9_-]{2,64}$/.test(String(process.env.DEFAULT_SCENIC_AREA_ID || ''))
  ? String(process.env.DEFAULT_SCENIC_AREA_ID)
  : 'tianmashan';

// Resolve before creating a client. vendor_real may intentionally boot in a blocked state.
const mqttRuntime = resolveMqttRuntimeConfig(process.env);
const MQTT_URL = mqttRuntime.url;
const MQTT_USERNAME = mqttRuntime.username;
const MQTT_PASSWORD = mqttRuntime.password;
const MQTT_CLIENT_ID = mqttRuntime.profile === 'vendor_real' ? stagingInstanceClientId(mqttRuntime.clientId) : mqttRuntime.clientId;
const MQTT_TELEMETRY_SPEED_UNIT = mqttRuntime.telemetrySpeedUnit;
const MQTT_COORD_SYSTEM = mqttRuntime.coordSystem;
const SUB_TOPICS = mqttRuntime.subscribeTopics;

function disableCloudbaseMetadataProbe() {
  if (!TCB_DISABLE_METADATA_PROBE) {
    return {
      applied: false,
      reason: 'disabled-by-env'
    };
  }

  try {
    const metadataUtils = require('@cloudbase/node-sdk/dist/utils/metadata');

    // Force the SDK to use public CloudBase endpoints instead of probing
    // Tencent metadata, which can hang in some cloud hosting/container setups.
    metadataUtils.lookupAppId = async () => '';

    return {
      applied: true,
      reason: 'forced-public-endpoint'
    };
  } catch (err) {
    console.warn('[WARN] Failed to disable CloudBase metadata probe:', err.message);
    return {
      applied: false,
      reason: 'patch-failed'
    };
  }
}

const metadataProbePatch = disableCloudbaseMetadataProbe();

function getCloudbaseConfigStatus() {
  const missingEnv = [];

  if (!TCB_ENV) {
    missingEnv.push('TCB_ENV');
  }
  const apiKeyConfigured = Boolean(CLOUDBASE_APIKEY);
  const secretPairConfigured = Boolean(TENCENTCLOUD_SECRETID && TENCENTCLOUD_SECRETKEY);
  if (!apiKeyConfigured && !secretPairConfigured) {
    missingEnv.push('CLOUDBASE_APIKEY_OR_CAM_SECRET_PAIR');
  }

  return {
    env: TCB_ENV || '',
    authMode: apiKeyConfigured ? 'apiKey' : secretPairConfigured ? 'secretPair' : 'none',
    runtimeAuthEnabled: CLOUDBASE_RUNTIME_AUTH,
    apiKeyConfigured,
    secretIdConfigured: Boolean(TENCENTCLOUD_SECRETID),
    secretKeyConfigured: Boolean(TENCENTCLOUD_SECRETKEY),
    metadataProbeDisabled: TCB_DISABLE_METADATA_PROBE,
    metadataProbePatchApplied: metadataProbePatch.applied,
    sdkTimeoutMs: TCB_TIMEOUT_MS,
    dbQueryTimeoutMs: DB_QUERY_TIMEOUT_MS,
    missingEnv,
    ready: missingEnv.length === 0
  };
}

// ---- CloudBase init ----
const cloudbaseConfigStatus = getCloudbaseConfigStatus();

if (!TCB_ENV) {
  console.warn('[WARN] TCB_ENV is empty. Please set TCB_ENV in cloud hosting env vars.');
}

if (
  (TENCENTCLOUD_SECRETID && !TENCENTCLOUD_SECRETKEY) ||
  (!TENCENTCLOUD_SECRETID && TENCENTCLOUD_SECRETKEY)
) {
  console.warn('[WARN] CAM secret pair is incomplete. Both TENCENTCLOUD_SECRETID and TENCENTCLOUD_SECRETKEY are required.');
} else if (!CLOUDBASE_APIKEY && !TENCENTCLOUD_SECRETID && !TENCENTCLOUD_SECRETKEY) {
  console.warn('[WARN] CloudBase database auth is missing. Inject CLOUDBASE_APIKEY or set a complete CAM secret pair.');
}

const tcbInitConfig = {
  env: TCB_ENV,
  timeout: TCB_TIMEOUT_MS
};

if (CLOUDBASE_APIKEY) {
  tcbInitConfig.accessKey = CLOUDBASE_APIKEY;
} else if (TENCENTCLOUD_SECRETID && TENCENTCLOUD_SECRETKEY) {
  tcbInitConfig.secretId = TENCENTCLOUD_SECRETID;
  tcbInitConfig.secretKey = TENCENTCLOUD_SECRETKEY;
}

const tcb = cloudbase.init(tcbInitConfig);
const db = tcb.database();

console.log(
  `[BOOT] CloudBase init ready env=${TCB_ENV || '(empty)'} authMode=${cloudbaseConfigStatus.authMode} timeout=${TCB_TIMEOUT_MS}ms metadataProbeDisabled=${TCB_DISABLE_METADATA_PROBE} patchApplied=${metadataProbePatch.applied}`
);

// Collections
const vehiclesCol = db.collection('vehicles');
const mqttLogsCol = db.collection('mqtt_logs');
const commandHistoryCol = db.collection('command_history');
const tripsCol = db.collection('trips');

// ---- MQTT state ----
let mqttConnected = false;
let lastMqttError = null;
let lastMessageAt = 0;
let lastMessageTopic = '';
let lastMessageUgvID = '';

function createRequestId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function getFirstDoc(queryResult) {
  return Array.isArray(queryResult?.data) && queryResult.data.length > 0
    ? queryResult.data[0]
    : null;
}

function buildVehicleDocument(existingDoc, updateData) {
  const nextDoc = {
    ...(existingDoc || {}),
    ...updateData
  };

  delete nextDoc._id;

  return nextDoc;
}

function getVehicleBusinessStatus(existingDoc, statusPayload) {
  if (existingDoc?.paymentHold) return 'maintenance';
  const runtimeStatus =
    statusPayload && typeof statusPayload.status === 'string'
      ? statusPayload.status
      : '';

  if (runtimeStatus === 'available' || runtimeStatus === 'online') {
    return 'available';
  }

  if (runtimeStatus === 'faulty' || runtimeStatus === 'maintenance' || runtimeStatus === 'fault') return 'fault';
  if (runtimeStatus === 'in_use' || runtimeStatus === 'active') return 'active';

  if (runtimeStatus === 'offline') {
    return 'offline';
  }

  const existingStatus = typeof existingDoc?.status === 'string' ? existingDoc.status : '';
  if (existingStatus) {
    return existingStatus;
  }

  return 'available';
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

function getVehicleStatusInfo(vehicle) {
  if (vehicle && vehicle.statusInfo && typeof vehicle.statusInfo === 'object') {
    return vehicle.statusInfo;
  }
  return vehicle && vehicle.status && typeof vehicle.status === 'object' ? vehicle.status : {};
}

function getVehicleLatestStatus(vehicle) {
  const latestPayload =
    vehicle && vehicle.latestPayload && typeof vehicle.latestPayload === 'object'
      ? vehicle.latestPayload
      : {};

  return latestPayload && latestPayload.payload && typeof latestPayload.payload === 'object'
    ? latestPayload.payload
    : {};
}

function getVehicleReportAt(vehicle) {
  const statusInfo = getVehicleStatusInfo(vehicle);
  const latestStatus = getVehicleLatestStatus(vehicle);
  return getTimestamp(vehicle?.lastReportAt ?? statusInfo.timestamp ?? vehicle?.latestPayload?.header?.timestamp ?? latestStatus.timestamp ?? 0);
}

function getVehicleAgeMs(vehicle, now = Date.now()) {
  const reportAt = getVehicleReportAt(vehicle);
  if (!Number.isFinite(reportAt) || reportAt <= 0) return Number.POSITIVE_INFINITY;
  const ageMs = now - reportAt;
  if (ageMs < 0 && Math.abs(ageMs) <= VEHICLE_STATUS_FUTURE_TOLERANCE_MS) {
    return 0;
  }
  return ageMs;
}

function isVehicleStatusFresh(vehicle, maxAgeMs = VEHICLE_STATUS_STALE_MS, now = Date.now()) {
  const ageMs = getVehicleAgeMs(vehicle, now);
  return Number.isFinite(ageMs) && ageMs >= 0 && ageMs <= maxAgeMs;
}

function withTimeout(promise, timeoutMs, label) {
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`${label} timeout after ${timeoutMs}ms`);
      err.code = 'DB_TIMEOUT';
      reject(err);
    }, timeoutMs);
  });

  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) {
      clearTimeout(timer);
    }
  });
}

const EARTH_PI = Math.PI;
const EARTH_A = 6378245.0;
const EARTH_EE = 0.00669342162296594323;

function isOutsideChina(lat, lng) {
  return lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271;
}

function transformLat(x, y) {
  let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  ret += (20.0 * Math.sin(6.0 * x * EARTH_PI) + 20.0 * Math.sin(2.0 * x * EARTH_PI)) * 2.0 / 3.0;
  ret += (20.0 * Math.sin(y * EARTH_PI) + 40.0 * Math.sin(y / 3.0 * EARTH_PI)) * 2.0 / 3.0;
  ret += (160.0 * Math.sin(y / 12.0 * EARTH_PI) + 320 * Math.sin(y * EARTH_PI / 30.0)) * 2.0 / 3.0;
  return ret;
}

function transformLng(x, y) {
  let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  ret += (20.0 * Math.sin(6.0 * x * EARTH_PI) + 20.0 * Math.sin(2.0 * x * EARTH_PI)) * 2.0 / 3.0;
  ret += (20.0 * Math.sin(x * EARTH_PI) + 40.0 * Math.sin(x / 3.0 * EARTH_PI)) * 2.0 / 3.0;
  ret += (150.0 * Math.sin(x / 12.0 * EARTH_PI) + 300.0 * Math.sin(x / 30.0 * EARTH_PI)) * 2.0 / 3.0;
  return ret;
}

function convertWgs84ToGcj02(lat, lng) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return null;
  }

  if (isOutsideChina(lat, lng)) {
    return {
      latitude: lat,
      longitude: lng,
      converted: false
    };
  }

  let dLat = transformLat(lng - 105.0, lat - 35.0);
  let dLng = transformLng(lng - 105.0, lat - 35.0);
  const radLat = lat / 180.0 * EARTH_PI;
  let magic = Math.sin(radLat);
  magic = 1 - EARTH_EE * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  dLat = (dLat * 180.0) / ((EARTH_A * (1 - EARTH_EE)) / (magic * sqrtMagic) * EARTH_PI);
  dLng = (dLng * 180.0) / (EARTH_A / sqrtMagic * Math.cos(radLat) * EARTH_PI);

  return {
    latitude: lat + dLat,
    longitude: lng + dLng,
    converted: true
  };
}

function normalizeTelemetryCoordinates(rawLatitude, rawLongitude, coordSystem) {
  if (!Number.isFinite(rawLatitude) || !Number.isFinite(rawLongitude) || Math.abs(rawLatitude) > 90 || Math.abs(rawLongitude) > 180 || (rawLatitude === 0 && rawLongitude === 0)) return null;
  if (coordSystem === 'unknown') {
    return { sourceCoordSystem: 'unknown', display: null, wgs84: null, gcj02: null };
  }
  if (coordSystem === 'gcj02') {
    const gcj02 = { latitude: rawLatitude, longitude: rawLongitude };
    return { sourceCoordSystem: 'gcj02', display: gcj02, wgs84: null, gcj02 };
  }
  const converted = convertWgs84ToGcj02(rawLatitude, rawLongitude);
  const wgs84 = { latitude: rawLatitude, longitude: rawLongitude };
  const gcj02 = converted ? { latitude: converted.latitude, longitude: converted.longitude } : null;
  return { sourceCoordSystem: 'wgs84', display: gcj02, wgs84, gcj02 };
}

// ---- MQTT client ----
let mqttClient = null;
let mqttState = mqttRuntime.connectionEnabled && cloudbaseConfigStatus.ready ? 'connecting' : 'blocked';
const mqttDiagnostics = { startedAt: Date.now(), connectCount: 0, reconnectCount: 0, closeCount: 0, lastConnectAt: null, lastDisconnectReason: null };

if (mqttRuntime.connectionEnabled && !cloudbaseConfigStatus.ready) {
  console.warn('[MQTT] connection blocked because CloudBase database authentication is not configured.');
}

if (mqttRuntime.connectionEnabled && cloudbaseConfigStatus.ready) {
mqttClient = mqtt.connect(MQTT_URL, {
  protocolVersion: 5,
  clientId: MQTT_CLIENT_ID,
  username: MQTT_USERNAME,
  password: MQTT_PASSWORD,
  reconnectPeriod: 2000,
  connectTimeout: 10 * 1000,
  clean: true
});

mqttClient.on('connect', () => {
  mqttDiagnostics.connectCount += 1;
  mqttDiagnostics.lastConnectAt = Date.now();
  mqttConnected = true;
  mqttState = 'connected';
  lastMqttError = null;
  console.log(`[MQTT] connected: ${MQTT_URL}`);

  mqttClient.subscribe(SUB_TOPICS, { qos: 0 }, (err, granted) => {
    if (err) {
      console.error('[MQTT] subscribe failed:', err.message);
      return;
    }
    console.log('[MQTT] subscribed:', granted);
  });
});

mqttClient.on('reconnect', () => {
  mqttDiagnostics.reconnectCount += 1;
  mqttConnected = false;
  mqttState = 'connecting';
  console.log('[MQTT] reconnecting...');
});

mqttClient.on('close', () => {
  mqttDiagnostics.closeCount += 1;
  mqttConnected = false;
  if (mqttState !== 'error') mqttState = 'connecting';
  console.log('[MQTT] connection closed');
});

mqttClient.on('error', (err) => {
  mqttConnected = false;
  mqttState = 'error';
  lastMqttError = err.message;
  console.error('[MQTT] error:', err.message);
});

mqttClient.on('disconnect', packet => {
  mqttDiagnostics.lastDisconnectReason = Number.isInteger(packet?.reasonCode) ? packet.reasonCode : null;
});

mqttClient.on('message', async (topic, payloadBuffer) => {
  const payloadText = payloadBuffer.toString();
  const now = Date.now();
  lastMessageAt = now;
  lastMessageTopic = topic;

  console.log('[MQTT] message received:', { topic, payloadText });

  let parsedPayload = null;
  let parseError = null;

  try {
    parsedPayload = JSON.parse(payloadText);
  } catch (e) {
    parseError = e.message;
  }

  const topicParts = topic.split('/');
  const topicTail = topicParts[topicParts.length - 1] || '';
  const isResponseTopic = topicTail === 'response';
  let ugvID = null;
  if (topicParts.length >= 2 && topicParts[0] === 'ugv') ugvID = topicParts[1];
  if (!ugvID) ugvID = parsedPayload?.ugvID || parsedPayload?.payload?.ugvID;
  if (ugvID) lastMessageUgvID = ugvID;

  let existingVehicle = null;
  let vehicleLookupError = null;
  if (ugvID) {
    try {
      const queryRes = await vehiclesCol.where({ ugvID }).limit(1).get();
      existingVehicle = getFirstDoc(queryRes);
      if (!existingVehicle) {
        try {
          existingVehicle = getFirstDoc(await vehiclesCol.doc(ugvID).get());
        } catch (error) {
          existingVehicle = null;
        }
      }
    } catch (error) {
      vehicleLookupError = error;
    }
  }
  const scenicAreaId = String(existingVehicle?.scenicAreaId || DEFAULT_SCENIC_AREA_ID);

  // 1) write mqtt_logs
  try {
    await mqttLogsCol.add({
      scenicAreaId,
      ugvID: ugvID || '',
      topic,
      payloadRaw: payloadText,
      payloadJson: parsedPayload,
      parseError,
      createdAt: now
    });
  } catch (dbErr) {
    console.error('[DB] write mqtt_logs failed:', dbErr.message);
  }

  // 2) update vehicles if ugvID exists
  try {
    if (!ugvID) return;
    if (vehicleLookupError) throw vehicleLookupError;

    const packetPayload =
      parsedPayload && parsedPayload.payload && typeof parsedPayload.payload === 'object'
        ? parsedPayload.payload
        : parsedPayload && typeof parsedPayload === 'object'
          ? parsedPayload
          : null;

    const packetHeader =
      parsedPayload && parsedPayload.header && typeof parsedPayload.header === 'object'
        ? parsedPayload.header
        : null;

    const updateData = {
      ugvID,
      scenicAreaId,
      updatedAt: now
    };

    if (isResponseTopic) {
      const responseTimestamp = Number(
        packetHeader?.timestamp ??
        packetPayload?.timestamp ??
        now
      );

      updateData.latestResponseTopic = topic;
      updateData.latestResponse = parsedPayload;
      updateData.latestResponseRaw = payloadText;
      updateData.latestResponseAt = Number.isFinite(responseTimestamp)
        ? responseTimestamp
        : now;

      if (packetPayload && typeof packetPayload === 'object') {
        updateData.responseInfo = packetPayload;

        const retCode = Number(packetPayload.ret_code);
        if (Number.isFinite(retCode)) {
          updateData.lastResponseCode = retCode;
        }

        if (typeof packetPayload.ret_msg === 'string' && packetPayload.ret_msg) {
          updateData.lastResponseMessage = packetPayload.ret_msg;
        }
      }
    } else {
      const rawLatitude = packetPayload ? Number(packetPayload.latitude ?? packetPayload.lat) : NaN;
      const rawLongitude = packetPayload ? Number(packetPayload.longitude ?? packetPayload.lng) : NaN;
      const rawSpeed = packetPayload ? packetPayload.speed : null;
      const speedKph = speedToKph(rawSpeed, MQTT_TELEMETRY_SPEED_UNIT);
      const reportTimestamp = Number(
        packetHeader?.timestamp ??
        packetPayload?.timestamp ??
        0
      );
      if (!acceptSampleTimestamp(reportTimestamp, getVehicleReportAt(existingVehicle), now)) return;
      const coordinates = normalizeTelemetryCoordinates(rawLatitude, rawLongitude, MQTT_COORD_SYSTEM);
      const displayCoords = coordinates?.display || null;
      if (!displayCoords && MQTT_COORD_SYSTEM !== 'unknown') return;
      const normalizedPayload = packetPayload && typeof packetPayload === 'object'
        ? {
            ...packetPayload,
            latitude: displayCoords ? displayCoords.latitude : packetPayload.latitude,
            longitude: displayCoords ? displayCoords.longitude : packetPayload.longitude,
            lat: displayCoords ? displayCoords.latitude : packetPayload.lat,
            lng: displayCoords ? displayCoords.longitude : packetPayload.lng,
            rawLatitude: Number.isFinite(rawLatitude) ? rawLatitude : packetPayload.rawLatitude,
            rawLongitude: Number.isFinite(rawLongitude) ? rawLongitude : packetPayload.rawLongitude,
            rawSpeed,
            telemetrySpeedUnit: MQTT_TELEMETRY_SPEED_UNIT,
            sourceCoordSystem: MQTT_COORD_SYSTEM,
            coordSystem: displayCoords ? 'gcj02' : 'unknown'
          }
        : packetPayload;
      if (normalizedPayload && !displayCoords && MQTT_COORD_SYSTEM === 'unknown') {
        delete normalizedPayload.latitude;
        delete normalizedPayload.longitude;
        delete normalizedPayload.lat;
        delete normalizedPayload.lng;
      }
      if (normalizedPayload && speedKph === null && MQTT_TELEMETRY_SPEED_UNIT === 'unknown') {
        delete normalizedPayload.speed;
      }

      updateData.latestTopic = topic;
      updateData.latestPayload = parsedPayload && typeof parsedPayload === 'object'
        ? {
            ...parsedPayload,
            payload: normalizedPayload
          }
        : parsedPayload; // Full packet including header
      updateData.latestRaw = payloadText;

      if (normalizedPayload && typeof normalizedPayload === 'object') {
        updateData.statusInfo = normalizedPayload;

        if (typeof normalizedPayload.status === 'string' && normalizedPayload.status) {
          updateData.runtimeStatus = normalizedPayload.status;
        }

        const battery = Number(normalizedPayload.electiricQuantity ?? normalizedPayload.battery);
        if (Number.isFinite(battery)) {
          updateData.battery = battery;
          updateData.batteryPercent = battery;
        }
      }

      if (displayCoords) {
        updateData.lat = displayCoords.latitude;
        updateData.lng = displayCoords.longitude;
        updateData.latitude = displayCoords.latitude;
        updateData.longitude = displayCoords.longitude;
        updateData.positionGcj02 = displayCoords;
      }
      if (Number.isFinite(rawLatitude) && Number.isFinite(rawLongitude)) {
        updateData.rawLatitude = rawLatitude;
        updateData.rawLongitude = rawLongitude;
        updateData.sourceCoordSystem = MQTT_COORD_SYSTEM;
        if (coordinates?.wgs84) updateData.positionWgs84 = coordinates.wgs84;
        if (MQTT_COORD_SYSTEM === 'unknown') {
          updateData.lat = null;
          updateData.lng = null;
          updateData.latitude = null;
          updateData.longitude = null;
          updateData.positionGcj02 = null;
        }
      }
      if (speedKph !== null) {
        updateData.speed = rawSpeed;
        updateData.speedKph = speedKph;
      } else if (MQTT_TELEMETRY_SPEED_UNIT === 'unknown') {
        updateData.speed = null;
        updateData.speedKph = null;
      }
      if (Number.isFinite(reportTimestamp)) {
        updateData.lastReportAt = reportTimestamp;
        updateData.heartbeatAt = new Date(reportTimestamp).toISOString();
      }
    }

    if (existingVehicle) {
      if (!isResponseTopic || !existingVehicle.status) {
        updateData.status = getVehicleBusinessStatus(existingVehicle, packetPayload);
      }
      await runTransaction(db, async transaction => {
        const reference = transaction.collection('vehicles').doc(existingVehicle._id || ugvID);
        const latestResult = await reference.get();
        const latest = Array.isArray(latestResult?.data) ? latestResult.data[0] : latestResult?.data;
        if (!latest) return;
        if (isResponseTopic) {
          if (Number(updateData.latestResponseAt) <= Number(latest.latestResponseAt || 0)) return;
          // A response must not overwrite position, ownership or business state.
          delete updateData.status;
        } else {
          if (!acceptSampleTimestamp(updateData.lastReportAt, getVehicleReportAt(latest), now)) return;
          updateData.status = getVehicleBusinessStatus(latest, packetPayload);
        }
        if (!isResponseTopic) await paymentService.recordMeterSample(transaction, { ...latest, ...updateData }, now);
        await reference.update(updateData);
      });
    } else {
      updateData.status = getVehicleBusinessStatus(null, isResponseTopic ? null : packetPayload);
      await vehiclesCol.add(updateData);
    }
  } catch (dbErr) {
    console.error('[DB] upsert vehicles failed:', dbErr.message);
  }
});
}

// ---- Routes ----
app.use((req, res, next) => {
  const rawRequestId = Array.isArray(req.headers['x-request-id']) ? req.headers['x-request-id'][0] : req.headers['x-request-id'];
  const candidate = String(rawRequestId || '').trim();
  req.requestId = /^[A-Za-z0-9._:-]{8,100}$/.test(candidate) ? candidate : createRequestId();
  res.setHeader('x-request-id', req.requestId);
  next();
});

// health check
function handleHealth(req, res) {
  const commandsEnabled = isCommandRuntimeEnabled(mqttRuntime);
  res.json({
    ok: true,
    service: 'mqtt-bridge-service',
    time: new Date().toISOString(),
    payments: { enabled: paymentService.enabled, processingEnabled: paymentService.processingEnabled },
    mqtt: {
      diagnostics: { ...mqttDiagnostics },
      connected: mqttConnected,
      state: mqttState,
      profile: mqttRuntime.profile,
      blockedReasons: mqttRuntime.blockedReasons,
      allowedVehicleCount: mqttRuntime.allowedUgvIds.length,
      clientId: MQTT_CLIENT_ID,
      configuredClientId: mqttRuntime.clientId,
      subTopics: SUB_TOPICS,
      lastError: lastMqttError,
      lastMessageAt,
      lastMessageTopic,
      lastMessageUgvID
    },
    commands: {
      enabled: commandsEnabled,
      allowedTypes: [...mqttRuntime.allowedCommandTypes],
      blockedReasons: commandsEnabled ? [] : getCommandRuntimeBlockedReasons(mqttRuntime),
      controlWindowExpiresAt: mqttRuntime.controlWindowExpiresAt
    },
    cloudbase: cloudbaseConfigStatus
  });
}

async function findOwnedActiveTrip(openid, ugvID) {
  const query = tripsCol.where({
    openid,
    status: db.command.in(['waiting_pickup', 'active', 'ongoing'])
  }).limit(20).get();
  const result = await withTimeout(query, DB_QUERY_TIMEOUT_MS, 'sendCommand.tripOwnership');
  const trip = (Array.isArray(result && result.data) ? result.data : []).find(
    (trip) => getTripVehicleIdentity(trip) === ugvID
  ) || null;
  if (!trip || trip.paymentProvider !== 'wechat') return null;
  try { await paymentService.assertPaidTrip(trip); return trip; } catch { return null; }
}

// Authenticated, ownership-bound protocol command. Raw MQTT topic/payload is intentionally unsupported.
async function handleSendCommand(req, res) {
  const requestId = req.requestId;
  try {
    const body = req.body || {};
    const { ugvID: rawUgvID, command, messageType } = body;
    const ugvID = String(rawUgvID || '').trim();
    console.log(
      `[HTTP] /sendCommand requestId=${requestId} ugvID=${ugvID || ''} messageType=${messageType || ''}`
    );

    if (Object.prototype.hasOwnProperty.call(body, 'topic') || Object.prototype.hasOwnProperty.call(body, 'payload')) {
      return res.status(400).json({ code: 'BRIDGE_RAW_COMMAND_FORBIDDEN', msg: 'Raw MQTT topic/payload mode is disabled', data: null, ok: false, message: 'Raw MQTT topic/payload mode is disabled', requestId });
    }

    const identity = getTrustedCloudBaseIdentity(req);
    if (!identity) {
      return res.status(401).json({ code: 'BRIDGE_AUTH_UNTRUSTED_IDENTITY', msg: 'Missing or invalid CloudBase private identity', data: null, ok: false, message: 'Missing or invalid CloudBase private identity', requestId });
    }
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(ugvID)) {
      return res.status(400).json({ code: 'BRIDGE_INVALID_VEHICLE', msg: 'Invalid ugvID', data: null, ok: false, message: 'Invalid ugvID', requestId });
    }
    if (!isCommandRuntimeEnabled(mqttRuntime)) {
      return res.status(503).json({
        code: 'BRIDGE_COMMANDS_DISABLED',
        msg: 'Vehicle commands are disabled for this deployment',
        data: { blockedReasons: getCommandRuntimeBlockedReasons(mqttRuntime) },
        ok: false,
        message: 'Vehicle commands are disabled for this deployment',
        requestId
      });
    }
    if (mqttRuntime.allowedUgvIds.length && !mqttRuntime.allowedUgvIds.includes(ugvID)) {
      return res.status(403).json({ code: 'BRIDGE_VEHICLE_NOT_ALLOWLISTED', msg: 'Vehicle is not allowlisted', data: null, ok: false, message: 'Vehicle is not allowlisted', requestId });
    }
    if (!mqttRuntime.allowedCommandTypes.has(String(messageType || ''))) {
      return res.status(400).json({ code: 'BRIDGE_COMMAND_NOT_ALLOWED', msg: 'messageType is disabled for this profile', data: null, ok: false, message: 'messageType is disabled for this profile', requestId });
    }
    const validationError = validateProtocolCommand(ugvID, String(messageType || ''), command);
    if (validationError) {
      return res.status(400).json({ code: 'BRIDGE_COMMAND_NOT_ALLOWED', msg: validationError, data: null, ok: false, message: validationError, requestId });
    }
    const ownedTrip = await findOwnedActiveTrip(identity.openid, ugvID);
    if (!ownedTrip) {
      return res.status(403).json({ code: 'BRIDGE_VEHICLE_FORBIDDEN', msg: 'Vehicle is not bound to the current active trip', data: null, ok: false, message: 'Vehicle is not bound to the current active trip', requestId });
    }

    if (ownedTrip.paymentProvider === 'wechat' && !signedIdentityMatches(req, paymentIdentity, identity.openid)) return res.status(401).json({ code: 'PAYMENT_IDENTITY_REQUIRED', msg: '支付身份已过期，请重新登录', requestId });
    const topic = `ugv/${ugvID}/platform`;
    const payload = buildPlatformCommandEnvelope(messageType, command);

    if (!topic || typeof topic !== 'string') {
      return res.status(400).json({
        code: 400,
        msg: 'Missing or invalid "topic"',
        data: null,
        ok: false,
        message: 'Missing or invalid "topic"',
        requestId
      });
    }

    if (payload === undefined) {
      return res.status(400).json({
        code: 400,
        msg: 'Missing "payload"',
        data: null,
        ok: false,
        message: 'Missing "payload"',
        requestId
      });
    }

    if (!mqttConnected) {
      return res.status(503).json({
        code: 'BRIDGE_MQTT_UNAVAILABLE',
        msg: 'MQTT is not connected',
        data: null,
        ok: false,
        message: 'MQTT is not connected',
        requestId
      });
    }

    if (ownedTrip.paymentProvider === 'wechat' && ownedTrip.status === 'waiting_pickup' && messageType === 'ugvSetMode' && Number(command.mode) === 3) {
      const claimed = await paymentService.claimInitialCommand(ownedTrip._id, identity.openid);
      if (!claimed) return res.status(409).json({ code: 'PAYMENT_COMMAND_ALREADY_ATTEMPTED', msg: '初始车辆指令已尝试发送，请恢复原行程或联系客服，勿重复发送', requestId });
    }

    const payloadString = JSON.stringify(payload);
    const publishedAt = Date.now();

    mqttClient.publish(topic, payloadString, { qos: PLATFORM_COMMAND_QOS, retain: false }, async (err) => {
      if (err) {
        console.error(`[MQTT] publish failed requestId=${requestId}:`, err.message);

        try {
          await withTimeout(
            commandHistoryCol.add({
              scenicAreaId: ownedTrip.scenicAreaId || DEFAULT_SCENIC_AREA_ID,
              topic,
              payload,
              payloadRaw: payloadString,
              result: 'failed',
              errorMessage: err.message,
              requestId,
              createdAt: publishedAt
            }),
            DB_QUERY_TIMEOUT_MS,
            'command_history.add(failed)'
          );
        } catch (dbErr) {
          console.error(`[DB] write command_history failed requestId=${requestId}:`, dbErr.message);
        }

        return res.status(500).json({
          code: 500,
          msg: 'MQTT publish failed',
          data: null,
          ok: false,
          message: 'MQTT publish failed',
          requestId
        });
      }

      // Publish success, write command_history
      try {
        await withTimeout(
          commandHistoryCol.add({
            scenicAreaId: ownedTrip.scenicAreaId || DEFAULT_SCENIC_AREA_ID,
            topic,
            payload,
            payloadRaw: payloadString,
            result: 'success',
            requestId,
            createdAt: publishedAt
          }),
          DB_QUERY_TIMEOUT_MS,
          'command_history.add(success)'
        );
      } catch (dbErr) {
        console.error(`[DB] write command_history failed requestId=${requestId}:`, dbErr.message);
      }

      return res.json({
        code: 0,
        msg: 'Command published',
        ok: true,
        message: 'Command published',
        requestId,
        data: {
          topic,
          payload
        }
      });
    });
  } catch (err) {
    console.error(`[HTTP] /sendCommand error requestId=${requestId}:`, err.message);
    return res.status(500).json({
      code: 500,
      msg: 'Internal server error',
      data: null,
      ok: false,
      message: 'Internal server error',
      requestId
    });
  }
}

// query vehicle latest status
async function handleVehicleStatus(req, res) {
  const requestId = req.requestId;
  try {
    const identity = getTrustedCloudBaseIdentity(req);
    if (!identity) {
      return res.status(401).json({ code: 'BRIDGE_AUTH_UNTRUSTED_IDENTITY', msg: 'Missing or invalid CloudBase private identity', data: null, ok: false, message: 'Missing or invalid CloudBase private identity', requestId });
    }
    if (!cloudbaseConfigStatus.ready) {
      return res.status(503).json({
        msg: 'CloudBase CAM configuration is incomplete',
        data: null,
        ok: false,
        code: 'CLOUDBASE_CONFIG_MISSING',
        message: 'CloudBase CAM configuration is incomplete',
        missingEnv: cloudbaseConfigStatus.missingEnv,
        requestId
      });
    }

    const ugvID = typeof req.query.ugvID === 'string' ? req.query.ugvID.trim() : '';
    console.log(`[HTTP] /vehicleStatus requestId=${requestId} ugvID=${ugvID || ''}`);

    if (!/^[A-Za-z0-9_-]{1,64}$/.test(ugvID)) {
      return res.status(400).json({
        code: 400,
        msg: 'Missing or invalid query param "ugvID"',
        data: null,
        ok: false,
        message: 'Missing or invalid query param "ugvID"',
        requestId
      });
    }

    if (!signedIdentityMatches(req, paymentIdentity, identity.openid)) return res.status(401).json({ code: 'PAYMENT_IDENTITY_REQUIRED', msg: '支付身份已过期，请重新登录', requestId });
    if (!(await findOwnedActiveTrip(identity.openid, ugvID))) {
      return res.status(403).json({ code: 'BRIDGE_VEHICLE_FORBIDDEN', msg: 'Vehicle is not bound to the current active trip', data: null, ok: false, message: 'Vehicle is not bound to the current active trip', requestId });
    }

    let result = await withTimeout(
      vehiclesCol.where({ ugvID }).get(),
      DB_QUERY_TIMEOUT_MS,
      'vehicles.where(ugvID).get'
    );
    if (!getFirstDoc(result)) {
      try {
        const byId = await withTimeout(
          vehiclesCol.doc(ugvID).get(),
          DB_QUERY_TIMEOUT_MS,
          'vehicles.doc(ugvID).get'
        );
        const existingById = getFirstDoc(byId);
        if (existingById) {
          result = { data: [existingById] };
        }
      } catch (e) {
        // ignore and keep not-found handling below
      }
    }

    const vehicle = getFirstDoc(result);
    if (!vehicle) {
      return res.status(404).json({
        code: 404,
        msg: `Vehicle not found: ${ugvID}`,
        data: null,
        ok: false,
        message: `Vehicle not found: ${ugvID}`,
        requestId
      });
    }

    if (!isVehicleStatusFresh(vehicle)) {
      const reportAt = getVehicleReportAt(vehicle);
      const now = Date.now();
      return res.status(409).json({
        code: 'BRIDGE_VEHICLE_STATUS_STALE',
        msg: 'vehicle status stale',
        data: {
          ugvID,
          reportAt,
          now,
          staleMs: VEHICLE_STATUS_STALE_MS
        },
        ok: false,
        message: 'vehicle status stale',
        requestId
      });
    }

    return res.json({
      code: 0,
      msg: 'ok',
      ok: true,
      mqttConnected,
      requestId,
      data: vehicle
    });
  } catch (err) {
    if (err && err.code === 'DB_TIMEOUT') {
      console.error(`[HTTP] /vehicleStatus timeout requestId=${requestId}:`, err.message);
      return res.status(504).json({
        ok: false,
        code: 'DB_TIMEOUT',
        msg: 'Database query timeout',
        data: null,
        message: 'Database query timeout',
        requestId
      });
    }
    console.error(`[HTTP] /vehicleStatus error requestId=${requestId}:`, err.message);
    return res.status(500).json({
      code: 500,
      msg: 'Database query failed',
      data: null,
      ok: false,
      message: 'Database query failed',
      requestId
    });
  }
}

registerStagingSimulation(app, {
  db, toGcj02: convertWgs84ToGcj02,
  toWgs84: (lat, lng) => {
    const point = convertWgs84ToGcj02(lat, lng);
    return { latitude: lat * 2 - point.latitude, longitude: lng * 2 - point.longitude };
  }
});

['', '/mqtt'].forEach((prefix) => {
  app.get(`${prefix}/health`, handleHealth);
  app.post(`${prefix}/sendCommand`, handleSendCommand);
  app.get(`${prefix}/vehicleStatus`, handleVehicleStatus);
});

const paymentProvider = createWechatPayProvider();
const paymentIdentity = createPaymentIdentityVerifier();
const paymentService = createPaymentService({
  db, provider: paymentProvider, identityReady: paymentIdentity.enabled,
  isVehicleControlReady: ugvID => mqttConnected && isCommandRuntimeEnabled(mqttRuntime) &&
    mqttRuntime.allowedUgvIds.includes(ugvID) && process.env.PAYMENT_ODOMETER_VERIFIED === 'true'
});
registerPaymentGateway(app, { service: paymentService, provider: paymentProvider, identityVerifier: paymentIdentity });
if (paymentService.processingEnabled) {
  const timer = setInterval(() => paymentService.sweep().catch(() => console.warn('[PAYMENT] worker unavailable')), 15000);
  timer.unref();
}

registerTripGatewayRoutes(app, {
  db,
  withTimeout,
  dbQueryTimeoutMs: DB_QUERY_TIMEOUT_MS,
  defaultScenicAreaId: DEFAULT_SCENIC_AREA_ID,
  paymentService, paymentIdentity,
  isMqttConnected: () => mqttConnected
});

// fallback route
app.use((req, res) => {
  res.status(404).json({
    ok: false,
    message: 'Not Found'
  });
});

// global error middleware
app.use((err, req, res, next) => {
  console.error('[HTTP] unhandled error:', err);
  res.status(500).json({
    ok: false,
    message: 'Internal server error'
  });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[HTTP] service listening on 0.0.0.0:${PORT}`);
});











