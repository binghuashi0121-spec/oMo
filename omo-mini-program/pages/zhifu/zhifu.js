const { paymentSuccessNotice } = require('../../utils/paymentSuccessNotice');
const { withNavigationLayout } = require('../../utils/navigationLayout');
const { isReservedSimulationVehicleId, isOumouPreview, isSimulationVehicle } = require('../../utils/simulationContext');
const { createPaymentFlow, canEnterTrip, paymentStatusText } = require('../../utils/paymentFlow');
const { buildModeCommand } = require('../../utils/vehicleControl');
const { callBridge, isBridgeSuccess } = require('../../utils/bridgeApi');
const { commandFailureFeedback } = require('../../utils/bridgeCommandFeedback');
const {
  shibinghuaSafeObject,
  shibinghuaSafeStorage,
  shibinghuaSafeString
} = require('../../utils/shibinghuaDefensive');

function buildTripPageUrl(trip) {
  const shibinghuaTrip = shibinghuaSafeObject(trip);
  if (!shibinghuaTrip.tripId) {
    return '';
  }

  const shibinghuaTripId = encodeURIComponent(shibinghuaSafeString(shibinghuaTrip.tripId));
  const shibinghuaUgvID = encodeURIComponent(shibinghuaSafeString(shibinghuaTrip.ugvID || shibinghuaTrip.vehicleId));
  const shibinghuaTripStatus = shibinghuaTrip.status || shibinghuaTrip.tripStatus || 'active';

  return shibinghuaTripStatus === 'waiting_pickup'
    ? `/pages/dengdaiquche/dengdaiquche?tripId=${shibinghuaTripId}&ugvID=${shibinghuaUgvID}`
    : `/pages/jinhangzhong/jinhangzhong?tripId=${shibinghuaTripId}&ugvID=${shibinghuaUgvID}`;
}

function getStoredTripInfo() {
  const shibinghuaTrip = shibinghuaSafeStorage('currentTripInfo', null);
  return shibinghuaTrip && shibinghuaTrip.tripId ? shibinghuaTrip : null;
}

function isPhaseOnePreview() {
  return typeof getApp === 'function' && isOumouPreview(getApp());
}

Page(withNavigationLayout({
  data: {
    deposit: '200.00',
    ugvID: '',
    paymentMessage: '',
    isSimulation: false
  },

  onLoad(options) {
    const shibinghuaOptions = shibinghuaSafeObject(options);
    const shibinghuaUgvID = shibinghuaOptions.ugvID || shibinghuaOptions.vehicleId
      ? decodeURIComponent(shibinghuaSafeString(shibinghuaOptions.ugvID || shibinghuaOptions.vehicleId)).trim()
      : '';

    if (shibinghuaUgvID) {
      this.setData({ ugvID: shibinghuaUgvID, isSimulation: isSimulationVehicle(shibinghuaUgvID) });
    }
  },

  onShareAppMessage() {
    return {};
  },

  onClick() {
    if (!isSimulationVehicle(this.data.ugvID)) {
      if (isReservedSimulationVehicleId(this.data.ugvID) || isPhaseOnePreview()) {
        wx.showToast({ title: '当前验证仅支持已准备的模拟车', icon: 'none' });
        return;
      }
      return this.payRealDeposit();
    }
    if (this._unlockSubmitting) return;

    this._unlockSubmitting = true;
    wx.showLoading({ title: '创建模拟订单' });

    setTimeout(() => {
      if (this.data.ugvID) {
        this.unlockVehicle(this.data.ugvID);
      } else {
        this._unlockSubmitting = false;
        wx.hideLoading();
        wx.showToast({ title: '参数错误：无车辆信息', icon: 'none' });
      }
    }, 1000);
  },

  paymentFlow() {
    if (!this._paymentFlow) this._paymentFlow = createPaymentFlow({ callBridge,
      requestPayment: args => new Promise((resolve, reject) => wx.requestPayment({ ...args, success: resolve, fail: reject }))
    });
    return this._paymentFlow;
  },

  async onShow() {
    if (!this.data.ugvID || isReservedSimulationVehicleId(this.data.ugvID) || isPhaseOnePreview() || this._payBusy) return;
    try {
      const payment = await this.paymentFlow().recover();
      if (!payment) return;
      this.setData({ paymentMessage: paymentStatusText(payment) });
      if (canEnterTrip(payment)) this.enterExistingTrip(payment.trip, payment);
    } catch (error) { this.setData({ paymentMessage: error.message || '支付状态待查询' }); }
  },

  async payRealDeposit() {
    if (this._payBusy || isReservedSimulationVehicleId(this.data.ugvID) || isPhaseOnePreview()) return;
    this._payBusy = true;
    wx.showLoading({ title: '确认支付状态', mask: true });
    try {
      const payment = await this.paymentFlow().pay(this.data.ugvID);
      this.setData({ paymentMessage: paymentStatusText(payment) });
      if (canEnterTrip(payment)) {
        const trip = payment.trip;
        wx.setStorageSync('currentTripInfo', { ...trip, tripStatus: trip.status, vehicleId: trip.ugvID });
        if (trip.status === 'active') this.enterExistingTrip(trip, payment);
        else this.sendVehicleCommand(trip.ugvID, 'ugvSetMode', buildModeCommand(trip.ugvID, 3), (success, result) => {
          if (success) this.openWaitingTrip(trip, payment);
          else this.handleVehicleCommandFailure(result, trip);
        });
      }
    } catch (error) { wx.showModal({ title: '支付状态', content: error.message || '网络异常，请重新查询', showCancel: false }); }
    finally { wx.hideLoading(); this._payBusy = false; }
  },

  enterExistingTrip(trip, payment) {
    const shibinghuaTrip = shibinghuaSafeObject(trip);
    const shibinghuaUrl = buildTripPageUrl(shibinghuaTrip);
    if (!shibinghuaUrl) {
      this._unlockSubmitting = false;
      wx.showToast({ title: '未找到未结束行程', icon: 'none' });
      return;
    }

    const shibinghuaStoredTrip = getStoredTripInfo() || {};
    const shibinghuaUgvID = shibinghuaTrip.ugvID || shibinghuaTrip.vehicleId || shibinghuaStoredTrip.ugvID || '';
    const shibinghuaTripStatus = shibinghuaTrip.status || shibinghuaTrip.tripStatus || 'active';
    wx.setStorageSync('currentTripInfo', {
      ...shibinghuaStoredTrip,
      ...shibinghuaTrip,
      vehicleId: shibinghuaUgvID,
      ugvID: shibinghuaUgvID,
      tripStatus: shibinghuaTripStatus
    });

    const notice = paymentSuccessNotice.queue(payment, wx);
    wx.reLaunch({ url: shibinghuaUrl, fail: () => paymentSuccessNotice.clear(notice) });
  },

  async navigateToExistingTrip(serverTrip) {
    const shibinghuaServerTrip = shibinghuaSafeObject(serverTrip);
    if (shibinghuaServerTrip.tripId) {
      this.enterExistingTrip(shibinghuaServerTrip);
      return;
    }

    const shibinghuaStoredTrip = getStoredTripInfo();
    if (shibinghuaStoredTrip && shibinghuaStoredTrip.tripId) {
      this.enterExistingTrip(shibinghuaStoredTrip);
      return;
    }

    wx.showLoading({ title: '正在定位行程...' });
    try {
      const shibinghuaResult = await callBridge({
        path: '/trip/active',
        method: 'GET'
      });
      wx.hideLoading();

      const shibinghuaTrip = shibinghuaSafeObject(shibinghuaResult && shibinghuaResult.data);
      if (!shibinghuaTrip.tripId) {
        this._unlockSubmitting = false;
        wx.showToast({ title: '未找到未结束行程', icon: 'none' });
        return;
      }

      this.enterExistingTrip(shibinghuaTrip);
    } catch (shibinghuaErr) {
      this._unlockSubmitting = false;
      wx.hideLoading();
      console.error('checkActiveTrip failed', shibinghuaErr);
      wx.showToast({ title: '获取行程失败，请重试', icon: 'none' });
    }
  },

  handleUnlockFailure(result) {
    const shibinghuaResult = shibinghuaSafeObject(result);
    const shibinghuaCode = shibinghuaResult.code;
    const shibinghuaMessage = shibinghuaResult.msg || '未知错误';
    const shibinghuaExistingTrip = shibinghuaResult.data ? shibinghuaResult.data : null;

    if (String(shibinghuaCode) === '1002') {
      console.info('[trip/unlock] resume unfinished trip', {
        requestId: shibinghuaResult.requestId ? shibinghuaResult.requestId : '',
        tripId: shibinghuaExistingTrip && shibinghuaExistingTrip.tripId,
        status: shibinghuaExistingTrip && shibinghuaExistingTrip.status
      });
      wx.showToast({ title: '正在恢复原行程', icon: 'none' });
      this.navigateToExistingTrip(shibinghuaExistingTrip);
      return;
    }

    this._unlockSubmitting = false;
    console.warn('[trip/unlock] failed', {
      code: shibinghuaCode,
      message: shibinghuaMessage,
      requestId: shibinghuaResult.requestId ? shibinghuaResult.requestId : '',
      data: shibinghuaResult.data ? shibinghuaResult.data : null
    });

    wx.showModal({
      title: '开锁失败',
      content: shibinghuaMessage,
      showCancel: false
    });
  },

  async sendVehicleCommand(ugvID, messageType, command, onDone) {
    const shibinghuaUgvID = shibinghuaSafeString(ugvID).trim();
    if (!shibinghuaUgvID) {
      if (typeof onDone === 'function') onDone(false, { code: 'BRIDGE_INVALID_VEHICLE', msg: '无车辆信息' });
      return;
    }

    try {
      const shibinghuaResult = await callBridge({
        path: '/sendCommand',
        method: 'POST',
        data: {
          ugvID: shibinghuaUgvID,
          messageType,
          command
        }
      });
      if (typeof onDone === 'function') onDone(isBridgeSuccess(shibinghuaResult), shibinghuaResult);
    } catch (shibinghuaErr) {
      console.warn('[MQTT] send command failed', { ugvID: shibinghuaUgvID, messageType, err: shibinghuaErr });
      if (typeof onDone === 'function') {
        onDone(false, { code: 'BRIDGE_REQUEST_FAILED', msg: '车辆指令请求失败' });
      }
    }
  },

  openWaitingTrip(trip, payment) {
    const notice = paymentSuccessNotice.queue(payment, wx);
    wx.reLaunch({
      fail: () => paymentSuccessNotice.clear(notice),
      url: `/pages/dengdaiquche/dengdaiquche?tripId=${encodeURIComponent(shibinghuaSafeString(trip.tripId))}&ugvID=${encodeURIComponent(shibinghuaSafeString(trip.ugvID))}`
    });
  },

  handleVehicleCommandFailure(result, trip) {
    const feedback = commandFailureFeedback(result);
    wx.showModal({
      ...feedback,
      success: (modalResult) => {
        if (!modalResult.confirm) {
          this.openWaitingTrip(trip);
          return;
        }

        wx.showLoading({ title: '正在取消...', mask: true });
        callBridge({
          path: '/trip/cancel',
          method: 'POST',
          data: { tripId: trip.tripId }
        }).then((cancelResult) => {
          wx.hideLoading();
          if (!isBridgeSuccess(cancelResult)) {
            wx.showToast({ title: (cancelResult && cancelResult.msg) || '取消失败', icon: 'none' });
            this.openWaitingTrip(trip);
            return;
          }
          wx.removeStorageSync('currentTripInfo');
          wx.showToast({ title: isSimulationVehicle(trip.ugvID) ? '测试订单已取消' : '已申请取消退款', icon: 'success' });
          setTimeout(() => wx.reLaunch({ url: '/pages/shouye2/shouye2' }), 800);
        }).catch((error) => {
          wx.hideLoading();
          console.error('cancel waiting trip after command failure', error);
          wx.showToast({ title: '取消失败，请在等待页重试', icon: 'none' });
          this.openWaitingTrip(trip);
        });
      }
    });
  },

  async unlockVehicle(ugvID) {
    const shibinghuaUgvID = shibinghuaSafeString(ugvID).trim();
    if (!shibinghuaUgvID) {
      this._unlockSubmitting = false;
      wx.hideLoading();
      wx.showToast({ title: '参数错误：无车辆信息', icon: 'none' });
      return;
    }

    try {
      const shibinghuaResult = await callBridge({
        path: '/trip/unlock',
        method: 'POST',
        data: { ugvID: shibinghuaUgvID }
      });

      wx.hideLoading();

      if (!isBridgeSuccess(shibinghuaResult)) {
        this.handleUnlockFailure(shibinghuaResult);
        return;
      }

      const shibinghuaPayload = shibinghuaSafeObject(shibinghuaResult.data);
      const shibinghuaResolvedUgvID = shibinghuaPayload.ugvID || shibinghuaPayload.vehicleId || shibinghuaUgvID;

      wx.setStorageSync('currentTripInfo', {
        tripId: shibinghuaPayload.tripId,
        orderNo: shibinghuaPayload.orderNo,
        runtimeId: shibinghuaPayload.runtimeId,
        vehicleId: shibinghuaResolvedUgvID,
        ugvID: shibinghuaResolvedUgvID,
        startTime: null,
        waitStartTime: Date.now(),
        tripStatus: 'waiting_pickup'
      });

      this.sendVehicleCommand(
        shibinghuaResolvedUgvID,
        'ugvSetMode',
        buildModeCommand(shibinghuaResolvedUgvID, 3),
        (commandSucceeded, commandResult) => {
          const trip = {
            tripId: shibinghuaPayload.tripId,
            ugvID: shibinghuaResolvedUgvID
          };
          if (!commandSucceeded) {
            this.handleVehicleCommandFailure(commandResult, trip);
            return;
          }
          wx.showToast({ title: '开锁成功', icon: 'success' });
          setTimeout(() => {
            this.openWaitingTrip(trip);
          }, 1000);
        }
      );
    } catch (shibinghuaErr) {
      this._unlockSubmitting = false;
      wx.hideLoading();
      console.error('trip/unlock failed', shibinghuaErr);
      wx.showToast({ title: '网络异常，请重试', icon: 'none' });
    }
  },

  async onClick_1() {
    if (this._payBusy) return;
    if (isReservedSimulationVehicleId(this.data.ugvID) || isPhaseOnePreview()) { wx.navigateBack(); return; }
    this._payBusy = true;
    try {
      const payment = await this.paymentFlow().cancel();
      if (payment) wx.showModal({ title: '取消结果', content: paymentStatusText(payment), showCancel: false });
      if (!payment || payment.status === 'closed') wx.navigateBack();
      else this.setData({ paymentMessage: paymentStatusText(payment) });
    } catch (error) { wx.showModal({ title: '状态待确认', content: error.message || '请稍后重试', showCancel: false }); }
    finally { this._payBusy = false; }
  }
}));
