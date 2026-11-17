const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { scenes } = require('./scenes.cjs');

const root = path.resolve(__dirname, '../..');
const source = path.join(root, 'omo-mini-program');
const output = path.join(os.homedir(), 'Desktop/oMo小程序-界面预览');
const marker = '.omo-ui-preview';
const runtime = fs.readFileSync(path.join(__dirname, 'runtime.js'), 'utf8');
let previewRuntime;
vm.runInNewContext(runtime, {
  module: { set exports(value) { previewRuntime = value; } },
  require(request) {
    if (request === './scenes') return scenes;
    if (request === '../utils/navigationLayout') return require('../../omo-mini-program/utils/navigationLayout');
    throw new Error(`Preview runtime import not allowed: ${request}`);
  }
}, { timeout: 1000 });

function readPageData(filename) {
  const modules = new Map();
  let definition;
  function load(file) {
    if (modules.has(file)) return modules.get(file).exports;
    const module = { exports: {} };
    modules.set(file, module);
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
      module, exports: module.exports, console: { log() {}, warn() {}, error() {} },
      Page(value) { definition = value; },
      require(request) {
        if (!request.startsWith('.')) throw new Error(`Unsupported preview import: ${request}`);
        const target = path.resolve(path.dirname(file), request + (path.extname(request) ? '' : '.js'));
        if (!target.startsWith(source + path.sep)) throw new Error('Preview import outside source');
        return load(target);
      },
      wx: new Proxy({}, { get() { throw new Error(`Platform call during data extraction: ${file}`); } })
    }, { filename: file, timeout: 1000 });
    return module.exports;
  }
  load(filename);
  if (!definition?.data) throw new Error(`Missing Page data: ${filename}`);
  return JSON.parse(JSON.stringify(definition.data));
}

function handlersIn(template) {
  return [...new Set([...template.matchAll(/(?:bind|catch)(?::)?[\w-]+\s*=\s*["']([A-Za-z_$][\w$]*)["']/g)]
    .map(match => match[1]).filter(name => name !== 'true' && name !== 'false'))];
}

function write(folder, relative, content) {
  const target = path.join(folder, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}

function shellQuote(value) { return "'" + value.replace(/'/g, "'\\''") + "'"; }

function build(destination = output) {
  if (fs.existsSync(destination) && !fs.existsSync(path.join(destination, marker))) {
    throw new Error(`该文件夹已有其他内容，请保留后更换预览目录：${destination}`);
  }
  const app = JSON.parse(fs.readFileSync(path.join(source, 'app.json'), 'utf8'));
  const config = JSON.parse(fs.readFileSync(path.join(source, 'project.config.json'), 'utf8'));
  const registered = new Set(app.pages);
  const represented = new Set(scenes.map(scene => scene.page));
  if (registered.size !== represented.size || [...represented].some(page => !registered.has(page))) {
    throw new Error('页面目录与主工程注册页面不一致，请补齐预览场景');
  }
  const ids = new Set(scenes.map(scene => scene.id));
  if (ids.size !== scenes.length) throw new Error('预览场景 ID 重复');
  for (const route of Object.values(previewRuntime.routes)) {
    for (const id of Object.values(route)) if (!ids.has(id)) throw new Error(`Missing preview destination: ${id}`);
  }
  const pageData = app.pages.map(page => {
    const template = fs.readFileSync(path.join(source, page + '.wxml'), 'utf8');
    const handlers = handlersIn(template);
    const key = path.basename(page);
    for (const name of handlers) if (!previewRuntime.handlerFor(key, name)) throw new Error(`Missing preview handler: ${key}.${name}`);
    return { page, key, template, handlers, defaults: readPageData(path.join(source, page + '.js')) };
  });
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const staging = fs.mkdtempSync(path.join(path.dirname(destination), '.omo-preview-build-'));
  try {
    const emit = (relative, content) => write(staging, relative, content);
    emit(marker, 'Generated UI preview. Refresh from the main project.\n');
    fs.cpSync(path.join(source, 'pictures'), path.join(staging, 'pictures'), { recursive: true });
    fs.cpSync(path.join(source, 'components'), path.join(staging, 'components'), { recursive: true, filter: file => !file.endsWith('.js') });
    emit('components/back/back.js', `const {openScene} = require('../../ui-preview/runtime');\nComponent({properties:{},data:{waiting:false},methods:{onBackTap(){openScene('jiaochejiemian');}}});\n`);
    fs.copyFileSync(path.join(source, 'app.wxss'), path.join(staging, 'app.wxss'));
    if (fs.existsSync(path.join(source, 'styles'))) {
      fs.cpSync(path.join(source, 'styles'), path.join(staging, 'styles'), { recursive: true });
    }
    // Only this display-only helper is shared; business utilities stay out of preview.
    emit('utils/navigationLayout.js', fs.readFileSync(path.join(source, 'utils/navigationLayout.js'), 'utf8'));
    const tools = fs.readFileSync(path.join(__dirname, 'toolbar.wxml'), 'utf8');
    const styles = fs.readFileSync(path.join(__dirname, 'toolbar.wxss'), 'utf8');
    for (const { page, key, template, handlers, defaults } of pageData) {
      const folder = path.dirname(page);
      fs.cpSync(path.join(source, folder), path.join(staging, folder), { recursive: true, filter: file => !file.endsWith('.js') });
      emit(page + '.wxml', template + '\n' + tools);
      fs.appendFileSync(path.join(staging, page + '.wxss'), '\n' + styles);
      emit(page + '.js', `require('../../ui-preview/runtime').register(${JSON.stringify(key)}, ${JSON.stringify(defaults, null, 2)}, ${JSON.stringify(handlers)}, ${template.includes('omoNavigationTop')});\n`);
    }
    emit('ui-preview/scenes.js', `module.exports = ${JSON.stringify(scenes, null, 2)};\n`);
    emit('ui-preview/runtime.js', runtime);
    emit('pages/ui_preview/index.js', `const scenes = require('../../ui-preview/scenes');
const {openScene} = require('../../ui-preview/runtime');
Page({
  data: {
    pageCount: ${app.pages.length}, sceneCount: scenes.length,
    groups: [...new Set(scenes.map(item => item.group))].map(title => ({title, items: scenes.filter(item => item.group === title)}))
  },
  openScene(event) { openScene(event.currentTarget.dataset.scene, {reset:true}); }
});\n`);
    for (const ext of ['wxml', 'wxss']) fs.copyFileSync(path.join(__dirname, 'directory.' + ext), path.join(staging, 'pages/ui_preview/index.' + ext));
    emit('pages/ui_preview/index.json', JSON.stringify({ navigationBarTitleText: 'oMo 界面预览', navigationStyle: 'default', navigationBarBackgroundColor: '#faf8f5' }, null, 2));
    emit('app.json', JSON.stringify({ pages: ['pages/ui_preview/index', ...app.pages], window: app.window }, null, 2));
    emit('app.js', 'App({globalData:{uiPreview:true}});\n');
    emit('project.config.json', JSON.stringify({
      appid: config.appid, compileType: 'miniprogram', projectname: 'oMo 界面预览',
      description: '本地前端界面预览 · 固定展示数据', setting: { es6: true, enhance: true, minified: false, urlCheck: true },
      packOptions: { ignore: [], include: [] }
    }, null, 2));
    const localSettings = path.join(destination, 'project.private.config.json');
    if (fs.existsSync(localSettings)) fs.copyFileSync(localSettings, path.join(staging, 'project.private.config.json'));
    const refresh = '#!/bin/zsh\n' + shellQuote(process.execPath) + ' ' + shellQuote(__filename)
      + '\nresult=$?\nif [[ $result -eq 0 ]]; then\n  print "预览已刷新，请回微信开发者工具点击编译。"\nelse\n  print "刷新失败，请保留报错信息。"\nfi\nread "reply?按回车关闭"\nexit $result\n';
    emit('刷新预览.command', refresh);
    fs.chmodSync(path.join(staging, '刷新预览.command'), 0o755);
    emit('使用说明.txt', `oMo 界面预览\n\n在微信开发者工具中导入本文件夹，打开“oMo 界面预览”。\n目录可直达全部页面和展示状态，原按钮可连续浏览用车流程。\n右侧“导航”默认收起，可随时展开、选页、返回目录或前后切页；切页保留展开状态。\n页面使用固定展示数据；地图底图需联网。\n修改主工程的模板、样式或图片后，双击“刷新预览.command”，再回工具点击编译。\n直接编辑本文件夹的生成文件会在刷新时被替换。\n主工程：${source}\n`);
    // Keep watched directory/file identities stable in an already-open DevTools project.
    // Validate the complete staged build before touching the destination; do not remove
    // local files or settings which are not owned by this generated build.
    if (!fs.existsSync(destination)) {
      fs.renameSync(staging, destination);
    } else {
      function syncDirectory(from, to) {
        fs.mkdirSync(to, { recursive: true });
        for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
          const input = path.join(from, entry.name);
          const target = path.join(to, entry.name);
          if (entry.isDirectory()) syncDirectory(input, target);
          else {
            const content = fs.readFileSync(input);
            if (!fs.existsSync(target) || !fs.readFileSync(target).equals(content)) {
              fs.writeFileSync(target, content);
              fs.chmodSync(target, fs.statSync(input).mode & 0o777);
            }
          }
        }
      }
      syncDirectory(staging, destination);
    }
    // Retire only known generated page files; leave unrelated local files intact.
    for (const key of ['shouye1', 'zhifuchenggong']) {
      const retired = path.join(destination, 'pages', key);
      for (const extension of ['js', 'json', 'wxml', 'wxss']) {
        fs.rmSync(path.join(retired, `${key}.${extension}`), { force: true });
      }
      if (fs.existsSync(retired) && fs.readdirSync(retired).length === 0) fs.rmdirSync(retired);
    }
    console.log(`已生成 ${app.pages.length} 个页面、${scenes.length} 种状态：${destination}`);
    return destination;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

if (require.main === module) build();
module.exports = { build, readPageData, handlersIn, output };
