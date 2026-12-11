const { withNavigationLayout } = require('../../utils/navigationLayout');
const { calculateTripFees, parkingCharges } = require('../../utils/tripPricing');
const { VEHICLE, validId, request, sameTrip, receiptPage, home, dialog, formatClock } = require('../../utils/scanRide');

function activeView(detail, tripId) {
  if (!sameTrip(detail, tripId) || detail.trip.status !== 'active') throw new Error('行程与本次模拟车不匹配');
  const { trip, runtime, vehicle } = detail;
  const stage = runtime?.simulationStage, now = runtime?.simulationNowMs ?? detail.simulationNowMs;
  const start = new Date(trip.startTime).getTime(), meters = runtime?.distanceMetersRaw;
  if (!validId(trip.runtimeId) || !Number.isFinite(start) || !Number.isFinite(now) || now < start ||
      !Number.isFinite(meters) || meters < 0 || !['driving','parked','resumed'].includes(stage) ||
      runtime.isTempParking !== (stage === 'parked')) throw new Error('服务器行程快照不完整');
  const parking = parkingCharges(runtime, now);
  if (stage === 'parked' && parking.activeStartAt == null) throw new Error('尚未读到本次临停的开始时间');
  const km = meters / 1000;
  const estimate = calculateTripFees(now - start, meters, runtime, now);
  return {
    stage, runtimeId: trip.runtimeId, orderNo: trip.orderNo, isTempParking: runtime.isTempParking,
    tripDurationStr: formatClock(now - start), totalDistance: km.toFixed(2),
    parkingDurationStr: formatClock(parking.activeStartAt != null ? now - parking.activeStartAt : 0),
    totalFee: estimate.total.toFixed(2),
    vehicleSerialText: VEHICLE, batteryText: Number.isFinite(vehicle?.batteryPercent) ? String(vehicle.batteryPercent) : '—',
    vehicleCapacityText: vehicle?.capacityText || '2人', vehicleRangeText: vehicle?.rangeText || '—'
  };
}

Page(withNavigationLayout({
  data: { loaded: true, confirmed: false, parkingSubmitting: false, isLoading: false, isTempParking: false,
    stage: '', error: '', orderNo: '', totalFee: '—', totalDistance: '—', batteryText: '—',
    tripDurationStr: '—', parkingDurationStr: '—', showSafetyPopup: false, showEndTripModal: false },
  onLoad(options) { this.tripId = options?.tripId; },
  onShow() { return this.refresh(); },
  onUnload() { this.closed = true; },
  onClick: home,
  onClick_1() { wx.navigateTo({ url: '/pages/bangzhu_B/bangzhu_B' }); },
  async refresh() {
    const attempt = this.readVersion = (this.readVersion || 0) + 1;
    try {
      if (!validId(this.tripId)) throw new Error('未找到本次模拟订单，请返回首页扫码');
      const detail = await request('/trip/detail', { tripId: this.tripId });
      if (this.closed || attempt !== this.readVersion) return;
      if (!sameTrip(detail, this.tripId)) throw new Error('当前订单不属于本次模拟车');
      if (detail.trip.status === 'completed') { wx.redirectTo({ url: receiptPage(this.tripId) }); return; }
      if (detail.trip.status === 'waiting_pickup') {
        wx.redirectTo({ url: '/pages/querenyongche1/querenyongche1?ugvID=' + VEHICLE }); return;
      }
      this.setData({ ...activeView(detail, this.tripId), confirmed: true, error: '' });
    } catch (e) {
      if (!this.closed && attempt === this.readVersion) this.setData({ confirmed: false, error: e.message });
    }
  },
  async onTempParkingChange(event) {
    const { confirmed, runtimeId, stage } = this.data;
    if (!confirmed || this.busy) return;
    const start = event?.detail?.value;
    if (!((start === true && stage === 'driving') || (start === false && stage === 'parked'))) return;
    this.busy = true;
    this.setData({ parkingSubmitting: true, isTempParking: stage === 'parked' });
    try {
      const action = start ? 'start' : 'end';
      await request('/trip/runtime', { runtimeId, parkingAction: action, operationId: 'ride_' + action + '_' + runtimeId });
    } catch (e) { if (!this.closed) dialog(e); }
    finally {
      if (!this.closed) await this.refresh();
      this.busy = false;
      if (!this.closed) this.setData({ parkingSubmitting: false });
    }
  },
  onEndTripTap() {
    if (this.data.confirmed && this.data.stage === 'resumed' && !this.busy) this.setData({ showSafetyPopup: true });
  },
  onSafetyCheckConfirm() { this.setData({ showSafetyPopup: false, showEndTripModal: true }); },
  onCancelEndTrip() { this.setData({ showEndTripModal: false }); },
  async onConfirmEndTrip() {
    if (this.busy || !this.data.confirmed || this.data.stage !== 'resumed' || !this.data.showEndTripModal) return;
    this.busy = true;
    this.setData({ isLoading: true, showEndTripModal: false });
    try {
      await request('/trip/end', { tripId: this.tripId });
    } catch (e) { if (!this.closed) dialog(e); }
    finally {
      // Only a completed server snapshot can advance to the settlement receipt.
      if (!this.closed) await this.refresh();
      this.busy = false;
      if (!this.closed) this.setData({ isLoading: false });
    }
  }
}));
