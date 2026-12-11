const fs = require('node:fs');
const path = require('node:path');

const repo = path.resolve(__dirname, '../../..');
const local = path.join(repo, '.local-workspace');
const source = path.join(repo, 'omo-mini-program');
const appId = 'wx5a2a75a6b09155e7';
const envId = 'omo-new-staging-d8fzvpuu8a129872';
const [option, ...extra] = process.argv.slice(2);
if (extra.length || (option !== undefined && !['--cashier', '--ride'].includes(option))) {
  throw new Error('Use assemble.cjs [--cashier|--ride]');
}
const cashier = option === '--cashier';
const ride = option === '--ride';
const pageDir = ride ? 'scan-ride' : cashier ? 'device-cashier' : 'phase-one-simulation';
const page = 'pages/' + pageDir + '/index';
const entryLabel = ride ? '首页扫码模拟行程' : cashier ? '微信支付联调' : '模拟订单联调';
const frontendExtensions = new Set(['.js', '.json', '.wxml', '.wxss', '.wxs', '.png', '.svg']);
const artworkNotices = new Set(['LICENSE-WeUI.txt', 'NOTICE-WeUI.txt']);

function readJson(filename) {
  return JSON.parse(fs.readFileSync(filename, 'utf8').replace(/^\uFEFF/, ''));
}

function copyFrontend(sourcePath, targetPath) {
  const info = fs.lstatSync(sourcePath);
  if (info.isDirectory()) {
    fs.mkdirSync(targetPath);
    for (const name of fs.readdirSync(sourcePath)) {
      if (name.startsWith('.') || name === 'node_modules') continue;
      copyFrontend(path.join(sourcePath, name), path.join(targetPath, name));
    }
  } else if (info.isFile() && (frontendExtensions.has(path.extname(sourcePath)) || artworkNotices.has(path.basename(sourcePath)))) {
    fs.copyFileSync(sourcePath, targetPath, fs.constants.COPYFILE_EXCL);
  }
}

function replaceOnce(text, original, replacement, label) {
  if (text.split(original).length !== 2) throw new Error('Preview source changed at ' + label);
  return text.replace(original, replacement);
}

function overlayHome(destination) {
  const home = path.join(destination, 'pages/shouye2');
  const jsFile = path.join(home, 'shouye2.js');
  const wxmlFile = path.join(home, 'shouye2.wxml');
  const wxssFile = path.join(home, 'shouye2.wxss');
  const jsRaw = fs.readFileSync(jsFile, 'utf8');
  const oldTemplate = fs.readFileSync(wxmlFile, 'utf8');
  let js = jsRaw.replace(/\r\n/g, '\n');
  js = replaceOnce(js, "const WECHAT_PHONE_LOGIN_FUNCTION = 'loginWithPhonePg';", [
    cashier
      ? "const { canOpenPhaseOneSimulation } = require('../../utils/phaseOneSimulationPreview');"
      : "const { canOpenPhaseOneSimulation, PHASE_ONE_SIMULATION_PAGE } = require('../../utils/phaseOneSimulationPreview');",
    "const WECHAT_PHONE_LOGIN_FUNCTION = 'loginWithPhonePg';"
  ].join('\n'), 'home imports');
  js = replaceOnce(js, '    isLoggedIn: false,\n    useWechatPhoneLogin: false,',
    '    isLoggedIn: false,\n    simulationPageAvailable: false,\n    useWechatPhoneLogin: false,', 'home data');
  js = replaceOnce(js, '  async prepareSimulation() {', [
    '  onPhaseOneSimulationTap() {',
    cashier
      ? "    if (canOpenPhaseOneSimulation(getApp())) wx.navigateTo({ url: '/" + page + "' });"
      : '    if (canOpenPhaseOneSimulation(getApp())) wx.navigateTo({ url: PHASE_ONE_SIMULATION_PAGE });',
    '  },',
    '  async prepareSimulation() {'
  ].join('\n'), 'home action');
  js = replaceOnce(js, '    this.setData({ isLoggedIn, showLoginMask, loginLoading, simulationAvailable: canUseSimulation(app) });', [
    '    this.setData({',
    '      isLoggedIn, showLoginMask, loginLoading,',
    '      simulationAvailable: canUseSimulation(app),',
    '      simulationPageAvailable: canOpenPhaseOneSimulation(app)',
    '    });'
  ].join('\n'), 'home onShow');
  js = replaceOnce(js, '    this.setData({ simulationAvailable: canUseSimulation(app) });', [
    '    this.setData({',
    '      simulationAvailable: canUseSimulation(app),',
    '      simulationPageAvailable: canOpenPhaseOneSimulation(app)',
    '    });'
  ].join('\n'), 'protected read result');
  fs.writeFileSync(jsFile, jsRaw.includes('\r\n') ? js.replace(/\n/g, '\r\n') : js);

  const previousEntry = [
    '  <view wx:if="{{simulationAvailable}}" style="position:fixed;top:240rpx;left:36rpx;z-index:20;background:#fff4e8;border-radius:16rpx;padding:16rpx;" catchtap="prepareSimulation">',
    '    <text>准备模拟车辆 · 测试环境</text>',
    '  </view>'
  ].join('\n');
  const previewEntry = '  <button wx:if="{{isLoggedIn && simulationPageAvailable && !showLoginMask}}" class="phase-one-simulation-entry" catchtap="onPhaseOneSimulationTap" aria-label="' + entryLabel + '">' + entryLabel + '</button>';
  const wxml = replaceOnce(oldTemplate.replace(/\r\n/g, '\n'), previousEntry, previewEntry, 'home template');
  fs.writeFileSync(wxmlFile, oldTemplate.includes('\r\n') ? wxml.replace(/\n/g, '\r\n') : wxml);
  fs.appendFileSync(wxssFile, [
    '',
    '.phase-one-simulation-entry {',
    '  position: fixed;',
    '  top: 240rpx;',
    '  left: 36rpx;',
    '  z-index: 20;',
    '  min-height: 96rpx;',
    '  padding: 12rpx 26rpx;',
    '  border-radius: 16rpx;',
    '  background: #fff4e8;',
    '  color: #663414;',
    '  font-size: 28rpx;',
    '  line-height: 72rpx;',
    '}',
    ''
  ].join('\n'));
}

const project = readJson(path.join(source, 'project.config.json'));
const { detectRuntimeEnvironment } = require(path.join(source, 'config/environments.js'));
const runtime = detectRuntimeEnvironment({ getAccountInfoSync: () => ({ miniProgram: { appId, envVersion: 'develop' } }) });
if (project.compileType !== 'miniprogram' || runtime.cloudEnvId !== envId) {
  throw new Error('Unexpected WeChat project or CloudBase environment');
}
const appConfig = readJson(path.join(source, 'app.json'));
if (!Array.isArray(appConfig.pages) || appConfig.pages[0] !== 'pages/shouye2/shouye2' || appConfig.pages.includes(page)) {
  throw new Error('Unexpected preview page manifest');
}

fs.mkdirSync(local, { recursive: true, mode: 0o700 });
const projectName = 'oumo-' + pageDir + '-dev';
const destination = fs.mkdtempSync(path.join(local, projectName + '-'));
for (const name of ['app.js', 'app.wxss', 'components', 'config', 'pages', 'pictures', 'styles', 'utils']) {
  copyFrontend(path.join(source, name), path.join(destination, name));
}
copyFrontend(path.join(__dirname, 'utils/phaseOneSimulationPreview.js'), path.join(destination, 'utils/phaseOneSimulationPreview.js'));
if (ride) {
  require('../scan-ride-preview/assemble.cjs')(destination, appConfig);
} else {
  const pageSource = cashier ? path.join(__dirname, '../device-cashier-preview/pages') : path.join(__dirname, 'pages');
  copyFrontend(path.join(pageSource, pageDir), path.join(destination, 'pages', pageDir));
  overlayHome(destination);
  appConfig.pages.splice(1, 0, page);
}
fs.writeFileSync(path.join(destination, 'app.json'), JSON.stringify(appConfig, null, 2) + '\n');
fs.writeFileSync(path.join(destination, 'project.config.json'), JSON.stringify({
  appid: appId,
  projectname: projectName,
  compileType: 'miniprogram',
  miniprogramRoot: './',
  description: '鸥眸' + entryLabel + '私有开发预览',
  setting: cashier || ride
    ? { ...project.setting, minified: true, uploadWithSourceMap: false }
    : { ...project.setting, minified: true },
  packOptions: project.packOptions
}, null, 2) + '\n');
process.stdout.write(destination + '\n');
