// All values in this file are display fixtures for the isolated UI project.
const car = { id: 1, ugvID: 'UI_PREVIEW_01', model: 'oMo_Standard', range: '约24km', capacity: '2人' };
const marker = { id: 1, latitude: 28.18, longitude: 112.945, iconPath: '/pictures/shouye/car.png', width: 48, height: 48 };
const map = { mapLatitude: marker.latitude, mapLongitude: marker.longitude, mapScale: 16, carMarkers: [marker] };
const trip = {
  displayVehicleId: car.ugvID, displayVehicleModel: car.model,
  displayOrderNo: 'UI-PREVIEW-001', depositText: '200.00元', originalCostText: '12.00元',
  adjustmentText: '0.00元', effectiveCostText: '12.00元', paymentLabel: '已记录支付', paidCostText: '12.00元',
  transactionIdText: '预览展示数据', orderStatusText: '已完成',
  formattedPaymentTime: '2026-11-14 10:00', formattedStartTime: '2026-11-14 10:02',
  formattedEndTime: '2026-11-14 10:20', refundTimeText: '2026-11-14 10:21', formattedDuration: '18分钟'
};
const messages = [
  { id: 'ui-message-1', sender: '行程提醒', content: '车辆已到达上车点，请确认车辆后上车。', type: 'system', isRead: false, timeStr: '10:02' },
  { id: 'ui-message-2', sender: '服务反馈', content: '您的反馈已收到。', type: 'interaction', isRead: true, timeStr: '09:30' }
];
const baseData = {
  shouye2: { ...map, isLoggedIn: true, selectedCar: car, simulationAvailable: false },
  shoudongshuru: { vehicleId: car.ugvID, ready: true },
  jiaochejiemian: { ...map, selectedCar: car, pickupDisplayText: '景区入口上车点', leaving: false },
  tuijianshangchedian: {
    previewLatitude: marker.latitude, previewLongitude: marker.longitude, previewScale: 16,
    previewMarkers: [marker], previewPolyline: [], previewRouteNodeCount: 0,
    currentAddress: '景区入口', locationStatus: 'ready', nearestDistanceText: '距上车点约120米',
    items: [
      { name: '景区入口上车点', address: '入口游客中心旁', tag: '推荐', time: '约2分钟', distance: '120米' },
      { name: '停车场上车点', address: '游客停车场出口', time: '约4分钟', distance: '260米' }
    ]
  },
  querenyongche1: { ugvID: car.ugvID, serialText: car.ugvID, modelText: car.model, capacityText: car.capacity, rangeText: car.range },
  zhifu: { deposit: '200.00', ugvID: car.ugvID, isSimulation: false },
  dengdaiquche: {
    ...map, loaded: true, statusText: '车辆正在赶来', etaText: '约2分钟', distanceText: '120米',
    waitDurationText: '00:45', pickupName: '景区入口上车点', showDevControls: false
  },
  jinhangzhong: {
    ...map, loaded: true, totalFee: '12.00', totalDistance: '1.20', tripDurationStr: '00:18:00',
    batteryText: '80%', vehicleSerialText: car.ugvID, vehicleRangeText: car.range,
    vehicleCapacityText: car.capacity, orderNo: trip.displayOrderNo, simulationAvailable: false
  },
  yiwancheng: {
    loading: false, trips: [{ tripId: 'ui-preview', orderNo: trip.displayOrderNo, ugvID: car.ugvID,
      timeText: '2026-11-14 10:20', durationText: '00:18:00', distanceText: '1.20km', costText: '￥12.00', statusText: '已完成' }]
  },
  mingxi: { loading: false, trip },
  tuikuan: { ...map, deposit: '200.00', totalFee: '12.00', refund: '188.00', refundStatusText: '退款成功', paymentId: '预览展示数据', tripId: trip.displayOrderNo, hasRoute: false },
  wode: { isLoggedIn: true, userInfo: { phone: '预览用户' } },
  wodexiaoxi: { showSkeleton: false, allMessages: messages, displayMessages: messages, isLoading: false, hasMore: false },
  guzhangbaoxiu: { vehicleId: car.ugvID },
  payment_acceptance: { available: true, enabled: false, busy: false, message: '固定展示数据', amountText: '1.00', maximumTotalText: '2.00' }
};
const groups = [
  { title: '首页与登录', pages: [['shouye2', '首页'], ['dengluyemian', '登录'], ['shoudongshuru', '输入车辆编号']] },
  { title: '叫车与用车', pages: [['jiaochejiemian', '选择车辆'], ['tuijianshangchedian', '选择上车点'], ['querenyongche1', '确认用车'], ['shiyongxuzhi_1', '用车须知'], ['zhifu', '支付押金'], ['dengdaiquche', '等待接驾'], ['jinhangzhong', '行程中']] },
  { title: '订单与我的', pages: [['wode', '我的'], ['yiwancheng', '订单列表'], ['mingxi', '订单明细'], ['tuikuan', '退款结果'], ['wodexiaoxi', '消息'], ['guzhangbaoxiu', '故障报修'], ['tijiaochenggong', '提交成功']] },
  { title: '帮助与协议', pages: [['fatiao', '协议目录'], ['shiyongxuzhi_2', '用车说明'], ['yinsizhengce', '隐私政策'], ...'ABCDEFGHIJ'.split('').map(id => [`bangzhu_${id}`, `帮助 ${id}`])] },
  { title: '独立弹窗与验收页', pages: [...[1, 2, 3, 4, 5].map(id => [`tanchuang_${id}`, `弹窗 ${id}`]), ['payment_acceptance', '资金验收界面']] }
];
const variants = {
  shouye2: [
    ['guest', '未登录', { isLoggedIn: false }],
    ['login-mask', '登录提示', { isLoggedIn: false, showLoginMask: true }],
    ['resume', '恢复订单', { showSuspendedTripEntry: true, suspendedTripStatusText: '等待接驾' }],
    ['no-position', '定位缺失', { carMarkers: [], selectedCar: null, positionStatusText: '暂无车辆定位' }]
  ],
  wode: [['guest', '未登录', { isLoggedIn: false, userInfo: null }]],
  dengdaiquche: [['payment-success', '支付成功弹窗', { showPaymentSuccess: true }], ['arrived', '车辆已到达', { showBoardingConfirm: true, statusText: '车辆已到达上车点', etaText: '已到达', distanceText: '0米' }]],
  jinhangzhong: [
    ['payment-success', '支付成功弹窗', { showPaymentSuccess: true }],
    ['parking', '临时停车', { isTempParking: true, parkingDurationStr: '00:03:00' }],
    ['end', '结束确认', { showEndTripModal: true }],
    ['safety', '安全提示', { showSafetyPopup: true }],
    ['reminder', '停车提醒', { showPopup: true, countdownStr: '00:30' }],
    ['loading', '结算中', { isLoading: true }]
  ],
  yiwancheng: [['empty', '无订单', { trips: [] }], ['loading', '加载中', { loading: true, trips: [] }]],
  mingxi: [['discount', '优惠调整', { trip: { ...trip, adjustmentText: '-2.00元', effectiveCostText: '10.00元' } }], ['surcharge', '正向调整', { trip: { ...trip, adjustmentText: '+2.00元', effectiveCostText: '14.00元' } }], ['missing', '金额待返回', { trip: { ...trip, originalCostText: '—', adjustmentText: '—', effectiveCostText: '—', refundTimeText: '退款处理中' } }], ['long', '长编号与金额', { trip: { ...trip, displayOrderNo: 'UI-PREVIEW-LONG-20261117-00000000000000001', transactionIdText: 'UI-TRANSACTION-20261117-0000000000000000000001', effectiveCostText: '12345.67元', formattedDuration: '120小时59分钟' } }], ['loading', '加载中', { loading: true, trip: null }], ['error', '刷新失败', { refreshError: '更新失败，请稍后重试' }]],
  tuikuan: [['pending', '退款处理中', { refundStatusText: '退款处理中' }]],
  querenyongche1: [['long', '长车辆编号', { serialText: 'OMO_PREVIEW_LONG_202611170001' }]],
  zhifu: [['pending', '支付结果待确认', { paymentMessage: '支付结果待确认' }]]
};
variants.wodexiaoxi = [['empty', '无消息', { allMessages: [], displayMessages: [] }]];
variants.guzhangbaoxiu = [['filled', '已填写', { selectedFault: '刹车损坏', faultDescription: '停车后发现刹车响应异常，请协助检查。' }]];
for (const id of 'BCDEFGHIJ') variants[`bangzhu_${id}`] = [['feedback', '联系反馈', { showFeedback: true }]];
const scenes = groups.flatMap(group => group.pages.flatMap(([key, title]) => {
  const page = `pages/${key}/${key}`;
  const data = baseData[key] || {};
  return [{ id: key, title, group: group.title, page, data }, ...(variants[key] || []).map(([suffix, label, extra]) => ({
    id: `${key}-${suffix}`, title: `${title} · ${label}`, group: group.title, page, data: { ...data, ...extra }
  }))];
}));
module.exports = { scenes };
