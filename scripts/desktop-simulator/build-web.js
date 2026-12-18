'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const { pathToFileURL } = require('node:url');
const { DATA } = require('./room');
const WEB = path.resolve(__dirname,'../../omo-admin-web');
const fromWeb = createRequire(path.join(WEB,'package.json'));
const load = name => import(pathToFileURL(fromWeb.resolve(name)).href);
const root = path.join(__dirname,'ui');
const local = f => path.join(root,f);

async function buildWeb(outDir=path.join(DATA,'web')) {
  const [{build},{default:vue},{default:components},{ElementPlusResolver}] = await Promise.all([
    load('vite'),load('@vitejs/plugin-vue'),load('unplugin-vue-components/vite'),load('unplugin-vue-components/resolvers')
  ]);
  // Use installed tools but not the ordinary config, proxy, credentials or output tree.
  await build({
    root, configFile:false,envFile:false,envDir:false,publicDir:false,mode:'desktop',
    cacheDir:path.join(DATA,'vite-cache'),logLevel:'error',
    plugins:[vue(),components({dirs:[],dts:false,resolvers:[ElementPlusResolver({importStyle:'css'})]})],
    resolve:{alias:[
      {find:/^@\/api(?:\/client)?$/,replacement:local('admin-api.js')},
      {find:/^@\/composables\/(useTelemetryClock|useVisiblePolling)$/,replacement:local('polling.js')},
      {find:'@',replacement:path.join(WEB,'src')},
      {find:/^vue$/,replacement:path.join(WEB,'node_modules/vue/dist/vue.runtime.esm-bundler.js')},
      {find:/^pinia$/,replacement:path.join(WEB,'node_modules/pinia/dist/pinia.mjs')},
      {find:/^element-plus\/(.+)$/,replacement:path.join(WEB,'node_modules/element-plus/$1')},
      {find:/^element-plus$/,replacement:path.join(WEB,'node_modules/element-plus/es/index.mjs')},
      {find:'@car',replacement:path.resolve(__dirname,'../../omo-mini-program/pictures/dengdaiquche/car.png')}
    ]},
    build:{outDir,emptyOutDir:false,target:'es2022',sourcemap:false,assetsInlineLimit:0,
      commonjsOptions:{include:[/node_modules/,/desktop-simulator\/routes\.js$/, /vehicleSimulatorCore\.js$/]},
      rollupOptions:{input:{console:local('console.html'),admin:local('admin.html')}}}
  });
  for(const file of ['console.html','admin.html']) {
    if(!fs.existsSync(path.join(outDir,file)))throw Error('缺少本地界面 '+file);
  }
}
module.exports={buildWeb,fromWeb};
if(require.main===module)buildWeb().catch(e=>{console.error(e.message);process.exitCode=1;});
