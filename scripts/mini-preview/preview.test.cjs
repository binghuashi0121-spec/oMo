const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { build, handlersIn } = require('./build.cjs');
const { scenes } = require('./scenes.cjs');
const source = path.resolve(__dirname, '../../omo-mini-program');
const registered = JSON.parse(fs.readFileSync(path.join(source, 'app.json'), 'utf8')).pages;

function runtimeHarness() {
  let definition;
  const navigations = [];
  const wx = new Proxy({
    redirectTo(options) { navigations.push(options.url); options.complete(); },
    reLaunch(options) { navigations.push(options.url); },
    showToast() {},
    getWindowInfo() { return { windowWidth: 390, statusBarHeight: 47 }; },
    getMenuButtonBoundingClientRect() { return { top: 51, bottom: 83, width: 87, height: 32 }; }
  }, {
    get(target, key) {
      assert.ok(key in target, `Unexpected platform access: ${String(key)}`);
      return target[key];
    }
  });
  const context = { module: { exports: {} }, require(request) {
    if (request === './scenes') return scenes;
    if (request === '../utils/navigationLayout') return require('../../omo-mini-program/utils/navigationLayout');
    throw new Error(`Unexpected preview dependency: ${request}`);
  }, wx, Page(value) { definition = value; } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'runtime.js'), 'utf8'), context);
  return {
    runtime: context.module.exports, navigations,
    load(sceneId, project) {
      const scene = scenes.find(item => item.id === sceneId);
      vm.runInNewContext(fs.readFileSync(path.join(project, scene.page + '.js'), 'utf8'), {
        require: () => context.module.exports
      });
      const page = {
        ...definition, data: JSON.parse(JSON.stringify(definition.data)),
        setData(data) { Object.assign(this.data, data); }
      };
      page.onLoad({ scene: sceneId });
      return page;
    }
  };
}

test('preview loads all scenes and bound actions using only local navigation', t => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'omo-ui-preview-'));
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
  const project = build(path.join(temporary, 'project'));
  const harness = runtimeHarness();
  const sampleEvent = { detail: { value: '预览输入', markerId: 1 }, currentTarget: { dataset: { index: 0, key: 'all', type: '刹车', id: 'ui-message-1' } } };
  for (const scene of scenes) {
    const page = harness.load(scene.id, project);
    assert.equal(page.data.uiPreviewTitle, scene.title);
    assert.equal(typeof page.data.uiPreviewExpanded, "boolean");
    const template = fs.readFileSync(path.join(source, scene.page + '.wxml'), 'utf8');
    if (template.includes('omoNavigationTop')) {
      assert.equal(page.data.omoNavigationTop, 85);
      page.onResize({ size: { windowWidth: 430 } });
      assert.equal(page.data.omoNavigationTop, 85);
    }
    for (const name of handlersIn(template)) {
      // Use a fresh page for every action so a preceding local edit cannot mask a regression.
      harness.load(scene.id, project)[name](sampleEvent);
    }
    page.uiPreviewNext();
    page.uiPreviewPrevious();
    const expanded = page.data.uiPreviewExpanded;
    page.uiPreviewToggle();
    assert.equal(page.data.uiPreviewExpanded, !expanded);
    page.uiPreviewToggle();
    assert.equal(page.data.uiPreviewExpanded, expanded);
    page.uiPreviewDirectory();
  }
  const allowed = new Set(scenes.map(item => '/' + item.page));
  allowed.add('/pages/ui_preview/index');
  for (const url of harness.navigations) assert.ok(allowed.has(url.split('?')[0]), url);
});

test('flow buttons reach each destination and local forms, parking and messages update', t => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'omo-ui-preview-'));
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
  const project = build(path.join(temporary, 'project'));
  const harness = runtimeHarness();
  const steps = [
    ['dengluyemian', 'onClick', 'shouye2'], ['dengluyemian', 'onQuickLogin', 'shouye2-guest'],
    ['shouye2', 'onClick_1', 'jiaochejiemian'], ['jiaochejiemian', 'onClick_2', 'querenyongche1'],
    ['querenyongche1', 'onClick_2', 'shiyongxuzhi_1'], ['shiyongxuzhi_1', 'onClick_1', 'zhifu'],
    ['zhifu', 'onClick', 'dengdaiquche-payment-success'],
    ['dengdaiquche-arrived', 'onConfirmBoarding', 'jinhangzhong-safety'],
    ['jinhangzhong-end', 'onConfirmEndTrip', 'tuikuan'], ['tuikuan', 'onClick', 'mingxi']
  ];
  for (const [id, event, target] of steps) {
    harness.load(id, project)[event]();
    assert.equal(harness.navigations.at(-1).split('scene=')[1], target);
  }
  for (const id of ['dengdaiquche-payment-success', 'jinhangzhong-payment-success']) {
    const notice = harness.load(id, project);
    const navigationCount = harness.navigations.length;
    assert.equal(notice.data.showPaymentSuccess, true);
    notice.blockPaymentSuccessTouch();
    assert.equal(notice.data.showPaymentSuccess, true);
    notice.dismissPaymentSuccess();
    assert.equal(notice.data.showPaymentSuccess, false);
    assert.equal(harness.navigations.length, navigationCount, 'dismiss stays on the current trip');
  }
  const navigation = harness.load('shouye2', project);
  navigation.uiPreviewToggle();
  const targetIndex = scenes.findIndex(item => item.id === 'wode');
  navigation.uiPreviewChooseScene({ detail: { value: String(targetIndex) } });
  assert.equal(harness.navigations.at(-1).split('scene=')[1], 'wode');
  const next = harness.load('wode', project);
  assert.equal(next.data.uiPreviewExpanded, true);
  assert.equal(next.data.uiPreviewSceneIndex, targetIndex);
  next.uiPreviewToggle();
  assert.equal(harness.load('shouye2', project).data.uiPreviewExpanded, false);
  const page = harness.load('jinhangzhong', project);
  page.onTempParkingChange({ detail: { value: true } });
  assert.equal(page.data.isTempParking, true);
  page.onEndTripTap();
  assert.equal(page.data.showEndTripModal, true);
  page.onCancelEndTrip();
  assert.equal(page.data.showEndTripModal, false);
  const login = harness.load('dengluyemian', project);
  login.onPhoneInput({ detail: { value: '13800000000' } });
  assert.equal(login.data.phone, '13800000000');
  login.onSendCode();
  assert.equal(login.data.code, '123456');
  const wechatLogin = harness.load('shouye2-guest', project);
  const navigationCount = harness.navigations.length;
  wechatLogin.setData({ useWechatPhoneLogin: true, showLoginMask: true });
  wechatLogin.onWechatPhoneNumber();
  assert.equal(wechatLogin.data.showLoginMask, false);
  assert.equal(wechatLogin.data.isLoggedIn, false);
  wechatLogin.setData({ showLoginMask: true });
  wechatLogin.onWechatPhoneNumber({ detail: { code: 'local-preview' } });
  assert.equal(wechatLogin.data.showLoginMask, false);
  assert.equal(wechatLogin.data.isLoggedIn, true);
  assert.equal(harness.navigations.length, navigationCount);
  const checkout = harness.load('payment_acceptance', project);
  checkout.verifyCheckout();
  assert.equal(checkout.data.checkoutMessage, '付款身份校验通过 · 展示数据');
  assert.equal(checkout.data.enabled, false);
  const messages = harness.load('wodexiaoxi', project);
  messages.onFilterSelect({ currentTarget: { dataset: { key: 'unread' } } });
  assert.equal(messages.data.displayMessages.length, 1);
  messages.onCardLongPress({ currentTarget: { dataset: { id: 'ui-message-1' } } });
  messages.batchMarkRead();
  assert.equal(messages.data.displayMessages.length, 0);
});

test('generated templates and resources match source and contain no business runtime', t => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'omo-ui-preview-'));
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
  const project = build(path.join(temporary, 'project'));
  assert.equal(new Set(scenes.map(item => item.page)).size, registered.length);
  assert.equal(new Set(scenes.map(item => item.id)).size, scenes.length);
  const businessCalls = /\b(?:callBridge|callContainer|callFunction|requestPayment|sendCommand|connectSocket)\s*\(/;
  function inspect(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) inspect(file);
      else if (entry.name.endsWith('.js')) assert.ok(!businessCalls.test(fs.readFileSync(file, 'utf8')), file);
    }
  }
  inspect(project);
  assert.deepEqual(fs.readFileSync(path.join(project, 'styles/passenger-visual.wxss')), fs.readFileSync(path.join(source, 'styles/passenger-visual.wxss')));
  assert.deepEqual(fs.readdirSync(path.join(project, 'utils')), ['navigationLayout.js']);
  assert.equal(fs.readFileSync(path.join(project, 'utils/navigationLayout.js'), 'utf8'),
    fs.readFileSync(path.join(source, 'utils/navigationLayout.js'), 'utf8'));
  assert.ok(!fs.existsSync(path.join(project, 'cloudfunctions')));
  for (const page of registered) {
    for (const extension of ['wxml', 'wxss']) {
      const original = fs.readFileSync(path.join(source, page + '.' + extension), 'utf8');
      assert.ok(fs.readFileSync(path.join(project, page + '.' + extension), 'utf8').startsWith(original));
    }
    const template = fs.readFileSync(path.join(project, page + '.wxml'), 'utf8');
    for (const [, src] of template.matchAll(/\bsrc=["']([^"']+)["']/g)) {
      if (src.includes('{{') || /^(https?:|data:|wxfile:)/.test(src)) continue;
      const asset = src.startsWith('/') ? path.join(project, src) : path.resolve(path.dirname(path.join(project, page)), src);
      assert.ok(fs.existsSync(asset), `${page}: ${src}`);
    }
    const config = JSON.parse(fs.readFileSync(path.join(project, page + '.json'), 'utf8'));
    for (const component of Object.values(config.usingComponents || {})) {
      assert.ok(fs.existsSync(path.resolve(path.dirname(path.join(project, page)), component + '.js')));
    }
  }
});

test('refresh preserves local settings and refuses unrelated directories', t => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'omo-ui-preview-'));
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
  const project = build(path.join(temporary, 'project'));
  const settings = '{"projectname":"预览本地设置","condition":{"miniprogram":{"list":[]}}}';
  fs.writeFileSync(path.join(project, 'project.private.config.json'), settings);
  const rootInode = fs.statSync(project).ino;
  const cssPath = path.join(project, 'pages/shouye2/shouye2.wxss');
  const cssInode = fs.statSync(cssPath).ino;
  fs.writeFileSync(cssPath, 'stale preview css');
  fs.writeFileSync(path.join(project, 'local-review.txt'), 'retain user notes');
  const retired = path.join(project, 'pages/shouye1');
  fs.mkdirSync(retired, { recursive: true });
  for (const extension of ['js', 'json', 'wxml', 'wxss']) fs.writeFileSync(path.join(retired, `shouye1.${extension}`), 'old generated page');
  fs.writeFileSync(path.join(retired, 'local-note.txt'), 'keep unrelated local file');
  build(project);
  for (const extension of ['js', 'json', 'wxml', 'wxss']) assert.ok(!fs.existsSync(path.join(retired, `shouye1.${extension}`)));
  assert.equal(fs.readFileSync(path.join(retired, 'local-note.txt'), 'utf8'), 'keep unrelated local file');
  assert.ok(!JSON.parse(fs.readFileSync(path.join(project, 'app.json'), 'utf8')).pages.includes('pages/shouye1/shouye1'));
  assert.ok(!scenes.some(scene => scene.id === 'shouye1'));
  assert.equal(fs.statSync(project).ino, rootInode);
  assert.equal(fs.statSync(cssPath).ino, cssInode);
  assert.ok(fs.readFileSync(cssPath, 'utf8').includes('passenger-visual.wxss'));
  assert.equal(fs.readFileSync(path.join(project, 'local-review.txt'), 'utf8'), 'retain user notes');
  assert.equal(fs.readFileSync(path.join(project, 'project.private.config.json'), 'utf8'), settings);
  assert.ok(!fs.existsSync(project + '.previous'));
  fs.writeFileSync(path.join(temporary, 'keep.txt'), 'keep');
  assert.throws(() => build(temporary), /已有其他内容/);
  assert.equal(fs.readFileSync(path.join(temporary, 'keep.txt'), 'utf8'), 'keep');
});
