const { paymentSuccessNotice } = require('../../utils/paymentSuccessNotice');
const { withNavigationLayout } = require('../../utils/navigationLayout');
const { isSimulationVehicle } = require('../../utils/simulationContext');
const { createSimulationDrive } = require('../../utils/simulationDrive');
const { parsePosition } = require('../../utils/vehiclePosition');
const VEHICLE_UGV_ID = 'OMO_0008';
const VEHICLE_POLL_INTERVAL_MS = 1000;
const {
  buildModeCommand
} = require('../../utils/vehicleControl');
const { callBridge, isBridgeSuccess } = require('../../utils/bridgeApi');
const { parkingSessionCharge, parkingCharges } = require('../../utils/tripPricing');

const DEFAULT_CAPACITY_TEXT = '2人';
const DEFAULT_FULL_RANGE_KM = 30;
const DEPOSIT_AMOUNT = 200;

function formatRangeText(rangeValue, batteryValue) {
  if (typeof rangeValue === 'string' && rangeValue.trim()) {
    return rangeValue.trim();
  }

  if (Number.isFinite(Number(rangeValue))) {
    return `约${Math.max(0, Math.round(Number(rangeValue)))}km`;
  }

  const battery = Number(batteryValue);
  if (Number.isFinite(battery)) {
    const estimatedRangeKm = Math.max(0, Math.round((battery / 100) * DEFAULT_FULL_RANGE_KM));
    return `约${estimatedRangeKm}km`;
  }

  return '未知';
}

Page(withNavigationLayout({
  data: {
    showPaymentSuccess: false,
    loaded: false,
    simulationAvailable: false,
    simulationDriving: false,
    parkingSubmitting: false,
    orderNo: '',
    
    totalFee: '0.00',
    totalDistance: '0.00',
    tripDurationStr: '00:00:00',
    
    isTempParking: false,
    parkingStartTime: 0,
    parkingDurationStr: '00:00:00',
    parkingTimer: null,
    
    // Fee related fields
    baseTimeFee: 0,
    distanceFee: 0,
    accumulatedParkingFee: 0, // Accumulated parking fee (without current session)
    currentParkingSessionFee: 0, // Current parking session fee
    showEndTripModal: false,
    showSafetyPopup: false,
    isLoading: false,

    mapLatitude: 39.909187,
    mapLongitude: 116.397451,
    mapScale: 14,
    carMarkers: [],
    trackPoints: [],
    trackPolyline: [],
    travelDistanceMeters: 0,
    isTracking: false,
    lastUpdateTime: 0,
    locationErrorCount: 0,
    tripStartTime: 0,
    tripTimer: null,
    trackedUgvID: VEHICLE_UGV_ID,
    hasFollowedVehicle: false,
    currentVehicleLatitude: null,
    currentVehicleLongitude: null,
    vehicleSerialText: VEHICLE_UGV_ID,
    vehicleRangeText: '约30km',
    vehicleCapacityText: DEFAULT_CAPACITY_TEXT,
    batteryText: '--'
  },

  onLoad(options) {
    if (options && options.tripId) {
      this.setData({ tripId: options.tripId });
    } else {
      // Try to restore tripId from local storage
      const currentTrip = wx.getStorageSync('currentTripInfo');
      if (currentTrip && currentTrip.tripId) {
        this.setData({ tripId: currentTrip.tripId });
      }
    }
    
    const routeUgvID = options && options.ugvID ? options.ugvID : '';
    const routeStartTime = options && options.startTime ? Number(options.startTime) : 0;
    const currentTripInfo = wx.getStorageSync('currentTripInfo');
    const restoredUgvID = routeUgvID ||
      (currentTripInfo && (currentTripInfo.ugvID || currentTripInfo.vehicleId)
        ? (currentTripInfo.ugvID || currentTripInfo.vehicleId)
        : '');
    if (restoredUgvID) {
      this.setData({
        trackedUgvID: restoredUgvID,
        vehicleSerialText: restoredUgvID
      });
    }
    this.setData({ simulationAvailable: isSimulationVehicle(this.data.trackedUgvID) });
    this._simulationDrive = createSimulationDrive({
      vehicleId: this.data.trackedUgvID,
      app: getApp(),
      send: async (messageType, command) => {
        const result = await callBridge({ path: '/sendCommand', method: 'POST', data: { ugvID: command.ugvID, messageType, command } });
        if (!isBridgeSuccess(result)) throw new Error(result.msg || '模拟指令失败');
      },
      changed: running => this.setData({ simulationDriving: running }),
      failed: error => wx.showToast({ title: error.message || '模拟行驶已停止', icon: 'none' })
    });
    // Restore tripId when available
    if (!this.data.tripId) {
      this.fetchActiveTrip();
    } else {
      // Load runtimeId
      this.fetchTripRuntimeId();
    }

    setTimeout(() => {
      this.setData({ loaded: true });
    }, 100);

    this.restoreParkingState();

    this.initMap();

    const tripInfo = wx.getStorageSync('currentTripInfo');
    const now = Date.now();
    const tripStartTime = routeStartTime || ((tripInfo && tripInfo.startTime) ? Number(tripInfo.startTime) : 0) || now;
    this.setData({
      tripStartTime,
      tripDurationStr: '00:00:00'
    });
    this.startTripTimer();

    // Start periodic data sync timer (every 15s)
    this.startDataSyncTimer();

    // Put vehicle into manual driving mode for in-trip use.
    this.activateManualDrivingMode();
  },

  fetchActiveTrip() {
    console.log('Checking active trip...');
    callBridge({
      path: '/trip/active',
      method: 'GET'
    }).then((result) => {
      const trip = result && result.data ? result.data : null;
      if (trip) {
        const tripStatus = trip.status || 'active';
        if (tripStatus === 'waiting_pickup') {
          wx.reLaunch({
            url: `/pages/dengdaiquche/dengdaiquche?tripId=${trip.tripId}&ugvID=${trip.ugvID || trip.vehicleId || 'OMO_0008'}`
          });
          return;
        }
        this.setData({
          tripId: trip.tripId,
          runtimeId: trip.runtimeId
        });
        this.fetchTripRuntimeId();
        console.log('Active trip restored, tripId:', this.data.tripId, 'runtimeId:', this.data.runtimeId);
      }
    }).catch((err) => {
      console.error('checkActiveTrip failed', err);
    });
  },

  fetchTripRuntimeId() {
    if (!this.data.tripId) {
      return;
    }

    const runtimeVersion = this._runtimeVersion = (this._runtimeVersion || 0) + 1;
    return callBridge({
      path: '/trip/detail',
      method: 'GET',
      data: { tripId: this.data.tripId }
    }).then((result) => {
      if (!isBridgeSuccess(result)) {
        throw new Error((result && result.msg) || 'trip detail failed');
      }

      if (runtimeVersion !== this._runtimeVersion || this._positionHidden) return false;
      const payload = result && result.data ? result.data : {};
      const trip = payload.trip || {};
      const runtime = payload.runtime || null;
      const runtimeId = trip.runtimeId || '';
      if (!runtimeId) {
        console.warn('runtimeId not found in trips record');
        return;
      }

      const serverMeters = Number(runtime && runtime.distanceMetersRaw) || 0;
      const meters = Math.max(serverMeters, Number(this.data.travelDistanceMeters) || 0);
      this._runtimeReady = true;
      this.setData({
        runtimeId,
        orderNo: trip.orderNo || trip.tripId || trip._id,
        travelDistanceMeters: meters,
        lastSyncedDistanceMeters: Math.max(serverMeters, Number(this.data.lastSyncedDistanceMeters) || 0),
        totalDistance: (meters / 1000).toFixed(2)
      });
      const serverStartTime = trip.startTime == null ? NaN : new Date(trip.startTime).getTime();
      const parking = parkingCharges(runtime, Date.now());
      this.setData({
        tripStartTime: Number.isFinite(serverStartTime) ? serverStartTime : this.data.tripStartTime,
        accumulatedParkingFee: parking.completedAmount,
        isTempParking: parking.activeStartAt != null,
        parkingStartTime: parking.activeStartAt || 0
      });
      if (parking.activeStartAt != null) {
        wx.setStorageSync('tempParkingState', { tripId: this.data.tripId, isParking: true, startTime: parking.activeStartAt });
        this.startParkingTimer();
      } else {
        wx.removeStorageSync('tempParkingState');
        if (this.data.parkingTimer) clearInterval(this.data.parkingTimer);
      }
      this.calculateTotalFee();
      console.log('runtimeId set:', runtimeId);
    }).catch((err) => {
      console.error('Failed to load trip detail:', err);
      return false;
    });
  },

  startDataSyncTimer() {
    if (this._syncTimer) clearInterval(this._syncTimer);
    this._syncTimer = setInterval(() => {
        this.syncTripData().catch(() => {});
    }, 15000);
  },

  syncTripData() {
    if (this._syncPromise) return this._syncPromise;
    this._syncPromise = this.flushTripData().finally(() => { this._syncPromise = null; });
    return this._syncPromise;
  },

  async flushTripData() {
    if (!this.data.runtimeId || !this._runtimeReady) await this.fetchTripRuntimeId();
    if (!this.data.runtimeId || !this._runtimeReady) throw new Error('行程数据尚未加载，请重试');
    const key = 'runtimePending_' + this.data.runtimeId;
    let pending = wx.getStorageSync(key);
    if (!pending) {
      const meters = Number(this.data.travelDistanceMeters) || 0;
      pending = {
        meters,
        data: {
          runtimeId: this.data.runtimeId,
          operationId: 'run_' + Date.now() + '_' + Math.random().toString(36).slice(2),
          distanceIncrement: Math.max(0, meters - (Number(this.data.lastSyncedDistanceMeters) || 0)),
          location: { lat: this.data.currentVehicleLatitude ?? this.data.mapLatitude, lng: this.data.currentVehicleLongitude ?? this.data.mapLongitude }
        }
      };
      wx.setStorageSync(key, pending);
    }
    const result = await callBridge({ path: '/trip/runtime', method: 'POST', data: pending.data });
    if (!isBridgeSuccess(result)) throw new Error(result.msg || '行程同步失败');
    const acknowledged = Math.max(Number(result.data?.distanceMetersRaw) || 0, Number(pending.meters) || 0, Number(this.data.lastSyncedDistanceMeters) || 0);
    this.setData({ lastSyncedDistanceMeters: acknowledged, travelDistanceMeters: Math.max(acknowledged, Number(this.data.travelDistanceMeters) || 0) });
    wx.removeStorageSync(key);
  },

  onSimulationDrive() {
    if (!this._runtimeReady || this.data.isTempParking || this.data.parkingSubmitting || this.data.isLoading) return;
    return this._simulationDrive?.start();
  },

  onSimulationStop() {
    return this._simulationDrive?.stop().catch(() => wx.showToast({ title: '连接中断，模拟车将自动停止', icon: 'none' }));
  },

  onUnload() {
    this._runtimeVersion = (this._runtimeVersion || 0) + 1;
    void this.onSimulationStop();
    this._positionEpoch = (this._positionEpoch || 0) + 1;
    this._positionHidden = true;
    if (this.data.parkingTimer) {
      clearInterval(this.data.parkingTimer);
    }
    if (this._locationTimer) {
      clearInterval(this._locationTimer);
      this._locationTimer = null;
    }
    if (this.data.tripTimer) {
      clearInterval(this.data.tripTimer);
    }
    if (this._syncTimer) {
      clearInterval(this._syncTimer);
      this._syncTimer = null;
    }
    this._vehicleStatusRequesting = false;
  },

  onShow() {
    this.showConfirmedPaymentNotice();
    this._positionHidden = false;
    this.syncVehicleModeState();
    if (this.data.tripId) void this.fetchTripRuntimeId();
    if (!this._syncTimer) this.startDataSyncTimer();
    if (this.data.isTracking && !this._locationTimer) {
      this._locationTimer = setInterval(() => {
        this.updateLocation();
      }, VEHICLE_POLL_INTERVAL_MS);
      this.updateLocation();
    }
  },

  onHide() {
    this._runtimeVersion = (this._runtimeVersion || 0) + 1;
    void this.onSimulationStop();
    if (this._syncTimer) clearInterval(this._syncTimer);
    this._syncTimer = null;
    this._positionEpoch = (this._positionEpoch || 0) + 1;
    this._positionHidden = true;
    if (this._locationTimer) {
      clearInterval(this._locationTimer);
      this._locationTimer = null;
    }
    this._vehicleStatusRequesting = false;
  },

  showConfirmedPaymentNotice() {
    if (paymentSuccessNotice.take(this.data.tripId, this.data.trackedUgvID, 'active', wx)) {
      this.setData({ showPaymentSuccess: true });
    }
  },

  dismissPaymentSuccess() { this.setData({ showPaymentSuccess: false }); },
  blockPaymentSuccessTouch() {},

  onShareAppMessage() {
    return {};
  },

  // Navigation Handlers
  onClick() {
    const currentTripInfo = wx.getStorageSync('currentTripInfo') || {};
    const tripId = this.data.tripId || currentTripInfo.tripId || '';
    const ugvID = this.data.trackedUgvID || currentTripInfo.ugvID || currentTripInfo.vehicleId || '';
    if (tripId) {
      wx.setStorageSync('currentTripInfo', {
        ...currentTripInfo,
        tripId,
        runtimeId: this.data.runtimeId || currentTripInfo.runtimeId || '',
        ugvID,
        vehicleId: ugvID || currentTripInfo.vehicleId || '',
        tripStatus: 'active',
        startTime: this.data.tripStartTime || currentTripInfo.startTime || Date.now()
      });
    }
    wx.reLaunch({ url: '/pages/shouye2/shouye2' });
  },
  onClick_1() {
    wx.navigateTo({ url: '/pages/bangzhu_F/bangzhu_F' });
  },
  onCallHelp() {
    wx.makePhoneCall({
      phoneNumber: '13962243668'
    });
  },

  restoreParkingState() {
    const parkingState = wx.getStorageSync('tempParkingState');
    if (parkingState && parkingState.isParking && parkingState.tripId === this.data.tripId) {
      const now = Date.now();
      const startTime = parkingState.startTime;
      this.setData({
        isTempParking: true,
        parkingStartTime: startTime
      });
      this.startParkingTimer();
    }
  },

  async onTempParkingChange(e) {
    if (this.data.parkingSubmitting || this.data.isLoading) return;
    const wasParking = this.data.isTempParking;
    this.setData({ parkingSubmitting: true, isTempParking: wasParking });
    try {
      await this._simulationDrive?.stop();
      await this.syncTripData();
      const action = e.detail.value ? 'start' : 'end';
      const result = await callBridge({
        path: '/trip/runtime', method: 'POST',
        data: { runtimeId: this.data.runtimeId, parkingAction: action, operationId: 'park_' + Date.now() + '_' + Math.random().toString(36).slice(2) }
      });
      if (!isBridgeSuccess(result)) throw new Error(result.msg || '停车状态更新失败');
      await this.fetchTripRuntimeId();
    } catch (error) {
      this.setData({ isTempParking: wasParking });
      wx.showToast({ title: error.message || '停车失败，请重试', icon: 'none' });
      await this.fetchTripRuntimeId();
    } finally {
      this.setData({ parkingSubmitting: false });
    }
  },

  startParkingTimer() {
    if (this.data.parkingTimer) clearInterval(this.data.parkingTimer);

    const updateTimer = () => {
      const now = Date.now();
      const diff = Math.floor((now - this.data.parkingStartTime) / 1000);
      
      const h = Math.floor(diff / 3600).toString().padStart(2, '0');
      const m = Math.floor((diff % 3600) / 60).toString().padStart(2, '0');
      const s = (diff % 60).toString().padStart(2, '0');
      
      this.setData({ parkingDurationStr: `${h}:${m}:${s}` });
    };

    updateTimer(); // Immediate update
    const timer = setInterval(updateTimer, 1000);
    this.setData({ parkingTimer: timer });
  },

  startTripTimer() {
    if (this.data.tripTimer) clearInterval(this.data.tripTimer);

    const updateTrip = () => {
      const now = Date.now();
      const diff = Math.floor((now - this.data.tripStartTime) / 1000);

      const h = Math.floor(diff / 3600).toString().padStart(2, '0');
      const m = Math.floor((diff % 3600) / 60).toString().padStart(2, '0');
      const s = (diff % 60).toString().padStart(2, '0');

      this.setData({ tripDurationStr: `${h}:${m}:${s}` });
      
      // Recalculate fee in real time
      this.calculateTotalFee();
    };

    updateTrip();
    const timer = setInterval(updateTrip, 1000);
    this.setData({ tripTimer: timer });
  },

  calculateTotalFee() {
    // 1. Time fee (0.5 RMB per minute)
    const now = Date.now();
    const durationMs = Math.max(0, now - this.data.tripStartTime);
    const durationMinutes = Math.ceil(durationMs / 1000 / 60);
    const timeFee = durationMinutes * 0.5;

    // 2. Distance fee: 10 RMB for first 1.5km, then 5 RMB per extra km
    // Use raw metres: display rounding must not change distance-price boundaries.
    const rawMeters = Number(this.data.travelDistanceMeters);
    const distanceKm = Number.isFinite(rawMeters) && rawMeters >= 0
      ? rawMeters / 1000
      : (parseFloat(this.data.totalDistance) || 0);
    let distanceFee = 0;
    
    if (distanceKm <= 1.5) {
      distanceFee = 10;
    } else {
      // Distance beyond 1.5km
      const extraDistance = distanceKm - 1.5;
      // Round up
      const extraUnits = Math.ceil(extraDistance);
      distanceFee = 10 + (extraUnits * 5);
    }

    // 3. Parking fee: first 5 minutes free, then 8 RMB per 5 minutes
    let currentSessionFee = 0;
    if (this.data.isTempParking) {
      currentSessionFee = parkingSessionCharge(now - this.data.parkingStartTime).amount;
    }

    const totalParkingFee = this.data.accumulatedParkingFee + currentSessionFee;
    let total = timeFee + distanceFee + totalParkingFee;
    
    this.setData({
      baseTimeFee: timeFee,
      distanceFee: distanceFee,
      currentParkingSessionFee: currentSessionFee,
      totalFee: total.toFixed(2) // Display realtime total
    });
  },
  sendVehicleCommand(messageType, command, onDone) {
    if (!this.data.trackedUgvID) {
      if (typeof onDone === 'function') onDone(false);
      return;
    }

    callBridge({
      path: '/sendCommand',
      method: 'POST',
      data: {
        ugvID: this.data.trackedUgvID,
        messageType,
        command
      }
    }).then((result) => {
      if (typeof onDone === 'function') onDone(isBridgeSuccess(result));
    }).catch((err) => {
      console.warn('[MQTT] send command failed', { messageType, command, err });
      if (typeof onDone === 'function') onDone(false);
    });
  },

  resumeManualDrivingMode(onDone) {
    const ugvID = this.data.trackedUgvID;
    if (!ugvID) {
      if (typeof onDone === 'function') onDone(false);
      return;
    }

    this.sendVehicleCommand(
      'ugvSetMode',
      buildModeCommand(ugvID, 3),
      (modeOk) => {
        if (typeof onDone === 'function') onDone(!!modeOk);
      }
    );
  },

  activateManualDrivingMode() {
    this.resumeManualDrivingMode();
  },

  syncVehicleModeState() {
    this.resumeManualDrivingMode();
  },

  parseVehicleStatus(raw) {
    const payload = raw && raw.data ? raw.data : raw;
    if (!payload || typeof payload !== 'object') return null;

    const status =
      payload.statusInfo && typeof payload.statusInfo === 'object'
        ? payload.statusInfo
        : payload.status && typeof payload.status === 'object'
          ? payload.status
          : {};
    const nested = payload.latestPayload && payload.latestPayload.payload ? payload.latestPayload.payload : {};

    const position = parsePosition(raw, Date.now(), this._lastPositionTimestamp || 0);
    if (!position) return null;
    const { latitude, longitude, speed, timestamp } = position;
    const batteryValue = payload.battery ?? status.electiricQuantity ?? nested.electiricQuantity;
    const rangeValue = payload.range ?? status.remainingRange ?? nested.remainingRange;
    const battery = Number(batteryValue);

    return {
      latitude,
      longitude,
      speed,
      timestamp,
      battery: Number.isFinite(battery) ? battery : null,
      batteryText: Number.isFinite(battery) ? `${Math.round(battery)}%` : '--',
      rangeText: formatRangeText(rangeValue, batteryValue),
      serialText: payload.ugvID || payload.vehicleId || nested.ugvID || this.data.trackedUgvID,
      capacityText: DEFAULT_CAPACITY_TEXT
    };
  },

  initMap() {
    this.startTripTracking(this.data.mapLatitude, this.data.mapLongitude);
  },

  startTripTracking(latitude, longitude) {
    if (this._locationTimer) {
      clearInterval(this._locationTimer);
    }

    const now = Date.now();

    this.setData({
      carMarkers: [],
      trackPoints: [],
      trackPolyline: [],
      isTracking: true,
      lastUpdateTime: now,
      locationErrorCount: 0,
      travelDistanceMeters: 0,
      lastSyncedDistanceMeters: 0,
      totalDistance: '0.00'
    });

    this.updateLocation();
    this._locationTimer = setInterval(() => {
      this.updateLocation();
    }, VEHICLE_POLL_INTERVAL_MS);
  },

  updateLocation() {
    if (!this.data.isTracking) {
      return;
    }

    if (this._vehicleStatusRequesting) {
      return this._positionRequest;
    }

    if (this._positionHidden) return;
    const epoch = this._positionEpoch || 0;
    if (!this._runtimeReady) return;
    this._vehicleStatusRequesting = true;

    this._positionRequest = callBridge({
      path: '/vehicleStatus',
      method: 'GET',
      data: {
        ugvID: this.data.trackedUgvID
      }
    }).then((result) => {
        if (this._positionHidden || epoch !== (this._positionEpoch || 0)) return;
        if (!isBridgeSuccess(result)) throw new Error(result.msg || "定位暂不可用");
        const vehicle = this.parseVehicleStatus(result);
        if (!vehicle) {
          return;
        }
        if (vehicle.timestamp === this._lastPositionTimestamp) return true;
        this._lastPositionTimestamp = vehicle.timestamp;
        this.setData({ positionStatusText: '车辆位置已更新' });

        const point = { latitude: vehicle.latitude, longitude: vehicle.longitude };
        const previousPoints = Array.isArray(this.data.trackPoints) ? this.data.trackPoints : [];
        const points = previousPoints.concat(point);
        const maxPoints = 1800;
        const trimmedPoints = points.length > maxPoints ? points.slice(points.length - maxPoints) : points;

        let addedDistance = 0;
        if (previousPoints.length > 0 && !this.data.isTempParking) {
          const lastPoint = previousPoints[previousPoints.length - 1];
          addedDistance = this.computeDistance(
            lastPoint.latitude,
            lastPoint.longitude,
            vehicle.latitude,
            vehicle.longitude
          );
        }

        const newTravelDistance = this.data.travelDistanceMeters + addedDistance;
        const totalDistanceKm = (newTravelDistance / 1000).toFixed(2);
        const nextTrackPolyline = trimmedPoints.length >= 2
          ? [{
            points: trimmedPoints,
            color: '#ef5b24',
            width: 4,
            dottedLine: false
          }]
          : [];

        const marker = {
          id: 1,
          latitude: vehicle.latitude,
          longitude: vehicle.longitude,
          iconPath: '/pictures/shouye/car.png',
          width: 32,
          height: 32
        };

        const updateData = {
          carMarkers: [marker],
          trackPoints: trimmedPoints,
          trackPolyline: nextTrackPolyline,
          lastUpdateTime: vehicle.timestamp,
          locationErrorCount: 0,
          travelDistanceMeters: newTravelDistance,
          totalDistance: totalDistanceKm,
          currentVehicleLatitude: vehicle.latitude,
          currentVehicleLongitude: vehicle.longitude,
          vehicleSerialText: vehicle.serialText || this.data.trackedUgvID,
          vehicleRangeText: vehicle.rangeText || this.data.vehicleRangeText,
          vehicleCapacityText: vehicle.capacityText || DEFAULT_CAPACITY_TEXT,
          batteryText: vehicle.batteryText || this.data.batteryText
        };

        if (!this.data.hasFollowedVehicle) {
          updateData.mapLatitude = vehicle.latitude;
          updateData.mapLongitude = vehicle.longitude;
          updateData.hasFollowedVehicle = true;
        }

        this.setData(updateData);
        return true;
      }).catch((err) => {
        if (this._positionHidden || epoch !== (this._positionEpoch || 0)) return;
        this.setData({ positionStatusText: '定位暂不可用，请检查网络' });
        console.warn('[Realtime] fetch vehicle status failed', err);
        const count = this.data.locationErrorCount + 1;
        this.setData({ locationErrorCount: count });
      }).finally(() => {
        if (epoch === (this._positionEpoch || 0)) this._vehicleStatusRequesting = false;
      });
    return this._positionRequest;
  },

  computeDistance(lat1, lng1, lat2, lng2) {
    const toRad = (deg) => deg * Math.PI / 180;
    const radLat1 = toRad(lat1);
    const radLat2 = toRad(lat2);
    const deltaLat = radLat2 - radLat1;
    const deltaLng = toRad(lng2 - lng1);
    const a = Math.sin(deltaLat / 2) * Math.sin(deltaLat / 2) +
      Math.cos(radLat1) * Math.cos(radLat2) *
      Math.sin(deltaLng / 2) * Math.sin(deltaLng / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    const earthRadius = 6371000;
    return earthRadius * c;
  },

  // End Trip Logic
  onEndTripTap() {
    // Network Check
    wx.getNetworkType({
      success: (res) => {
        if (res.networkType === 'none') {
          wx.showToast({
            title: '网络不可用，请检查连接',
            icon: 'none'
          });
          return;
        }
        this.setData({
          showSafetyPopup: true,
          showEndTripModal: false
        });
      }
    });
  },

  onCancelEndTrip() {
    this.setData({ showEndTripModal: false });
  },

  async onConfirmEndTrip() {
    if (this.data.isLoading || this.data.parkingSubmitting) return;
    this.setData({ showEndTripModal: false, isLoading: true });

    try {
      await this._simulationDrive?.stop();
      // Finish any outstanding sync, then flush a fresh snapshot before settlement.
      if (this._syncPromise) await this._syncPromise;
      if (this._positionRequest) await this._positionRequest;
      if (await this.updateLocation() !== true) throw new Error('最后位置尚未同步，请重试结束用车');
      await this.syncTripData();
      if (this.data.travelDistanceMeters > this.data.lastSyncedDistanceMeters) await this.syncTripData();
    } catch (error) {
      this.setData({ isLoading: false });
      wx.showModal({ title: '行程尚未同步', content: error.message || '请重试', showCancel: false });
      return;
    }
    const totalDistance = this.data.totalDistance;

    callBridge({
      path: '/trip/end',
      method: 'POST',
      data: {
        tripId: this.data.tripId,
        distance: totalDistance
      }
    }).then((result) => {
      this.setData({ isLoading: false });
      if (!isBridgeSuccess(result)) {
        wx.showModal({
          title: '结束失败',
          content: (result && result.msg) || '未知错误',
          showCancel: false
        });
        return;
      }

      const payload = result && result.data ? result.data : {};
      const settledTotalFee = Number(payload.totalFee != null ? payload.totalFee : this.data.totalFee);
      const safeTotalFee = Number.isFinite(settledTotalFee) ? settledTotalFee : 0;
      const routePoints = Array.isArray(this.data.trackPoints) ? this.data.trackPoints : [];
      const routeCenter = {
        latitude: this.data.currentVehicleLatitude ?? this.data.mapLatitude,
        longitude: this.data.currentVehicleLongitude ?? this.data.mapLongitude,
        scale: this.data.mapScale
      };

      wx.setStorageSync('tripResult', {
        tripId: this.data.tripId,
        settlement: {
          deposit: DEPOSIT_AMOUNT,
          refund: parseFloat(Math.max(0, DEPOSIT_AMOUNT - safeTotalFee).toFixed(2))
        },
        pricing: {
          totalFee: parseFloat(safeTotalFee.toFixed(2))
        }
      });
      wx.setStorageSync('lastRouteTrackPoints', routePoints);
      wx.setStorageSync('lastRouteMapCenter', routeCenter);

      wx.removeStorageSync('tempParkingState');
      wx.removeStorageSync('currentTripInfo');
      if (this._syncTimer) clearInterval(this._syncTimer);
      wx.showToast({ title: '用车结束', icon: 'success' });

      clearInterval(this.data.tripTimer);
      if (this.data.parkingTimer) clearInterval(this.data.parkingTimer);
      if (this._locationTimer) clearInterval(this._locationTimer);

      setTimeout(() => {
        wx.reLaunch({
          url: '/pages/tuikuan/tuikuan?tripId=' + this.data.tripId
        });
      }, 1500);
    }).catch((err) => {
      this.setData({ isLoading: false });
      console.error('trip/end call failed', err);
      wx.showModal({
        title: '网络错误',
        content: '请检查网络连接后重试',
        showCancel: false
      });
    });
  },

  performEndTripRequest() {
    return new Promise((resolve, reject) => {
      setTimeout(() => {
        // Simulate 90% success rate
        if (Math.random() > 0.1) {
          resolve();
        } else {
          reject(new Error('Network Error'));
        }
      }, 1500);
    });
  },

  onSafetyCheckConfirm() {
    this.setData({
      showSafetyPopup: false,
      showEndTripModal: true
    });
  }
}));


























