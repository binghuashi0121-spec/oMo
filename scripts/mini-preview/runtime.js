const scenes = require('./scenes');
const { withNavigationLayout } = require('../utils/navigationLayout');
const directory = '/pages/ui_preview/index';
let currentScene = '';
let history = [];
let navigating = false;
let navigationExpanded = false;
const sceneOptions = scenes.map(scene => ({ id: scene.id, title: scene.title }));

function openScene(id, options = {}) {
  const scene = scenes.find(item => item.id === id);
  if (!scene || navigating) return;
  if (options.reset) history = [];
  if (options.remember !== false && currentScene && currentScene !== id) {
    history.push(currentScene);
    history = history.slice(-50);
  }
  navigating = true;
  wx.redirectTo({
    url: `/${scene.page}?scene=${encodeURIComponent(scene.id)}`,
    fail() { wx.showToast({ title: '页面未打开，请重新选择', icon: 'none' }); },
    complete() { navigating = false; }
  });
}

function back(fallback = 'shouye2') {
  openScene(history.pop() || fallback, { remember: false });
}

function showDirectory() {
  history = [];
  currentScene = '';
  wx.reLaunch({ url: directory });
}

const routes = {
  shouye2: { onScanCode: 'shoudongshuru', onClick_1: 'jiaochejiemian', onClick_2: 'wode', onResumeSuspendedTripTap: 'dengdaiquche' },
  wode: { onClick: 'yiwancheng', onClick_1: 'wodexiaoxi', onClick_2: 'bangzhu_G', onClick_3: 'fatiao', onClick_4: 'shouye2' },
  dengluyemian: { onClick: 'shouye2', onClick_1: 'shouye2', onQuickLogin: 'shouye2-guest' },
  shoudongshuru: { onClick: 'shouye2', onClick_1: 'bangzhu_B', onClick_2: 'querenyongche1', onScan: 'querenyongche1' },
  jiaochejiemian: { onClick: 'shouye2', onClick_1: 'bangzhu_A', onLocationTap: 'tuijianshangchedian', onClick_2: 'querenyongche1' },
  tuijianshangchedian: { onClick: 'bangzhu_C', onConfirmTap: 'jiaochejiemian' },
  querenyongche1: { onClick: 'jiaochejiemian', onClick_1: 'bangzhu_D', onClick_2: 'shiyongxuzhi_1' },
  shiyongxuzhi_1: { onClick_1: 'zhifu' },
  zhifu: { onClick: 'dengdaiquche-payment-success' },
  dengdaiquche: { onClick: 'shouye2', onClick_1: 'bangzhu_J', onConfirmBoarding: 'jinhangzhong-safety', onCancelWait: 'shouye2' },
  jinhangzhong: { onClick: 'shouye2', onClick_1: 'bangzhu_F', onCallHelp: 'bangzhu_F', onConfirmEndTrip: 'tuikuan' },
  yiwancheng: { onClick_1: 'bangzhu_E', onTripDetailTap: 'mingxi' },
  mingxi: { onClick_1: 'bangzhu_I', onClick_2: 'guzhangbaoxiu', onClick_3: 'shouye2' },
  tuikuan: { onClick: 'mingxi' },
  guzhangbaoxiu: { onClick_1: 'bangzhu_H', onSubmit: 'tijiaochenggong' },
  fatiao: { onClick_1: 'shiyongxuzhi_2', onClick_2: 'yinsizhengce' }
};

function filterMessages(page) {
  const filter = page.data.currentFilter;
  page.setData({
    displayMessages: page.data.allMessages.filter(item => filter === 'all'
      || (filter === 'unread' ? !item.isRead : item.type === filter)),
    showSkeleton: false, isLoading: false, hasMore: false, isRefresherOpen: false
  });
}

const actions = {
  dismissPaymentSuccess(page) { page.setData({ showPaymentSuccess: false }); },
  blockPaymentSuccessTouch() {},
  onClick() { back(); },
  onClick_1() { back(); },
  onRequireLoginTap() { openScene('dengluyemian'); },
  onHomeBackgroundTap(page) {
    if (!page.data.useWechatPhoneLogin) actions.onFirstTapAnywhere(page);
  },
  onFirstTapAnywhere(page) { if (!page.data.isLoggedIn) page.setData({ showLoginMask: true }); },
  onDismissWechatLogin(page) { page.setData({ showLoginMask: false }); },
  onWechatPhoneNumber(page, event) {
    if (!page.data.useWechatPhoneLogin || !page.data.showLoginMask || page.data.loginLoading) return;
    page.setData({ showLoginMask: false, isLoggedIn: page.data.isLoggedIn || Boolean(event.detail.code) });
  },
  blockWechatLoginTouch() {},
  onLogoutTap(page) { page.setData({ isLoggedIn: false, userInfo: null }); },
  onPhoneInput(page, event) { page.setData({ phone: event.detail.value }); },
  onCodeInput(page, event) { page.setData({ code: event.detail.value }); },
  onPhoneWrapperTap(page) { page.setData({ focusPhone: true }); },
  onSendCode(page) { page.setData({ code: '123456', countdown: 0 }); wx.showToast({ title: '验证码已填入', icon: 'none' }); },
  onManualInput(page, event) { page.setData({ vehicleId: event.detail.value, ready: true }); },
  onManualTap(page) { page.setData({ focusManual: true }); },
  onMarkerTap(page) {
    page.setData({ selectedCar: scenes.find(item => item.id === 'shouye2').data.selectedCar });
  },
  onMapTap(page) { page.setData({ selectedCar: null }); },
  onChooseLocation(page) {
    page.setData({ currentAddress: '停车场上车点', selectedIndex: 1, selectedLocationName: '停车场上车点' });
  },
  onSelectSpot(page, event) {
    const index = Number(event.currentTarget.dataset.index);
    const spot = page.data.items[index];
    if (spot) page.setData({ selectedIndex: index, selectedLocationName: spot.name, currentAddress: spot.name });
  },
  onPreviewMarkerTap(page) { page.setData({ selectedIndex: 0, selectedLocationName: '景区入口上车点' }); },
  onTempParkingChange(page, event) { page.setData({ isTempParking: Boolean(event.detail.value), parkingDurationStr: '00:03:00' }); },
  onEndTripTap(page) { page.setData({ showEndTripModal: true }); },
  onCancelEndTrip(page) { page.setData({ showEndTripModal: false }); },
  onSafetyCheckConfirm(page) { page.setData({ showSafetyPopup: false }); },
  onPopupTap(page) { page.setData({ showPopup: false }); },
  onFeedbackTap(page) { page.setData({ showFeedback: true }); },
  closeFeedback(page) { page.setData({ showFeedback: false }); },
  onIdInput(page, event) { page.setData({ vehicleId: event.detail.value }); },
  onScanTap(page) { page.setData({ vehicleId: 'UI_PREVIEW_01' }); },
  onSelectFault(page, event) { page.setData({ selectedFault: event.currentTarget.dataset.type }); },
  onDescriptionInput(page, event) { page.setData({ faultDescription: event.detail.value }); },
  onCameraTap(page) { page.setData({ tempFilePaths: [{ tempFilePath: '/pictures/shouye/car.png' }] }); },
  onFilterSelect(page, event) { page.setData({ currentFilter: event.currentTarget.dataset.key }); filterMessages(page); },
  onRefresherRefresh(page) { filterMessages(page); },
  loadMore(page) { filterMessages(page); },
  onCardLongPress(page, event) { page.setData({ isBatchMode: true, selectedIds: [event.currentTarget.dataset.id] }); },
  onCardTap(page, event) {
    const id = event.currentTarget.dataset.id;
    if (page.data.isBatchMode) {
      const selected = page.data.selectedIds;
      page.setData({ selectedIds: selected.includes(id) ? selected.filter(item => item !== id) : [...selected, id] });
    } else {
      page.setData({ allMessages: page.data.allMessages.map(item => item.id === id ? { ...item, isRead: true } : item) });
      filterMessages(page);
    }
  },
  exitBatchMode(page) { page.setData({ isBatchMode: false, selectedIds: [] }); },
  selectAll(page) { page.setData({ selectedIds: page.data.displayMessages.map(item => item.id) }); },
  batchMarkRead(page) {
    page.setData({
      allMessages: page.data.allMessages.map(item => page.data.selectedIds.includes(item.id) ? { ...item, isRead: true } : item),
      isBatchMode: false,
      selectedIds: []
    });
    filterMessages(page);
  },
  batchDelete(page) {
    page.setData({
      allMessages: page.data.allMessages.filter(item => !page.data.selectedIds.includes(item.id)),
      isBatchMode: false,
      selectedIds: []
    });
    filterMessages(page);
  },
  prepareSimulation(page) { page.setData({ positionStatusText: '固定展示位置' }); },
  onDevEmergencyStop(page) { page.setData({ statusText: '车辆已停止', etaText: '已停止' }); },
  onSimulationDrive(page) { page.setData({ simulationDriving: true }); },
  onSimulationStop(page) { page.setData({ simulationDriving: false }); },
  pay(page) { page.setData({ message: '付款成功 · 展示数据', payment: { status: 'paid', paymentId: 'UI-PAYMENT-001' } }); },
  refresh(page) { page.setData({ message: '状态已刷新 · 展示数据', busy: false }); },
  prepareIdentity(page) {
    page.setData({ identityPreparation: { preparationRef: 'I' + 'a'.repeat(28), status: 'pending',
      expiresAt: '2099-01-01T00:00:00.000Z' }, identityMessage: '身份已准备，等待负责人核对' });
  },
  verifyCheckout(page) { page.setData({ checkoutMessage: '付款身份校验通过 · 展示数据' }); },
  copyPreparationRef() { wx.showToast({ title: '核对编号 · 展示数据', icon: 'none' }); },
  cancel(page) { page.setData({ message: '验收单已关闭 · 展示数据', payment: { status: 'closed', paymentId: 'UI-PAYMENT-001' } }); }
};

function handlerFor(key, name) {
  const target = routes[key] && routes[key][name];
  if (target) return () => openScene(target);
  return actions[name];
}

function register(key, defaults, handlers, usesNavigationLayout = false) {
  const definition = {
    data: { ...defaults, uiPreviewExpanded: false, uiPreviewSceneOptions: sceneOptions },
    onLoad(options = {}) {
      const scene = scenes.find(item => item.id === options.scene && item.page === `pages/${key}/${key}`)
        || scenes.find(item => item.id === key);
      currentScene = scene.id;
      this._sceneIndex = scenes.indexOf(scene);
      // Clone fixtures so editing a local form never changes another scene's defaults.
      const data = JSON.parse(JSON.stringify(scene.data));
      this.setData({
        ...data,
        uiPreviewTitle: scene.title,
        uiPreviewExpanded: navigationExpanded,
        uiPreviewSceneIndex: this._sceneIndex
      });
    },
    uiPreviewDirectory() { showDirectory(); },
    uiPreviewPrevious() { openScene(scenes[(this._sceneIndex + scenes.length - 1) % scenes.length].id); },
    uiPreviewNext() { openScene(scenes[(this._sceneIndex + 1) % scenes.length].id); },
    uiPreviewToggle() {
      navigationExpanded = !this.data.uiPreviewExpanded;
      this.setData({ uiPreviewExpanded: navigationExpanded });
    },
    uiPreviewChooseScene(event) {
      const scene = scenes[Number(event.detail.value)];
      if (scene) openScene(scene.id);
    }
  };
  handlers.forEach(name => {
    const handler = handlerFor(key, name);
    if (!handler) throw new Error(`Missing preview handler: ${key}.${name}`);
    definition[name] = function(event = {}) {
      handler(this, { detail: event.detail || {}, currentTarget: { dataset: event.currentTarget?.dataset || {} } });
    };
  });
  Page(usesNavigationLayout ? withNavigationLayout(definition, wx) : definition);
}

module.exports = { register, openScene, showDirectory, handlerFor, routes };
