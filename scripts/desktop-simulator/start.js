'use strict';
const { serve } = require('./server');
const { prepareMini } = require('./prepare-mini');
const { buildWeb } = require('./build-web');
const { listenForStop, running } = require('./stop');
const { openDesktop } = require('./open');

async function showDesktop() {
  const warnings = await openDesktop();
  for (const text of warnings) console.warn(text);
  if (!warnings.length) console.log('已请求 Edge 和微信开发者工具打开本机演练。');
}

async function main() {
  const autoOpen = process.argv.includes('--open');
  if (autoOpen && await running()) {
    console.log('继续使用正在运行的本机场景，保留原有订单和时间。');
    await showDesktop();
    return;
  }
  // Acquire the loopback ports before touching a running preview's assets.
  const service = await serve();
  let closing, shutdownSocket;
  function shutdown() {
    if (closing) return closing;
    shutdownSocket?.close();
    closing = service.close().then(()=>{
      console.log('已退出，演练记录仅保留在本机。');
      return true;
    }).catch(()=>{
      console.error('本机演练归档失败，请检查目录可写权限和可用空间。');
      process.exitCode=1;
      return false;
    });
    return closing;
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  try {
    await buildWeb();
    if (closing) return;
    const folder = prepareMini(service);
    shutdownSocket=await listenForStop(shutdown);
    console.log([
      'oMo · 仅本机模拟，初始时间已暂停',
      '虚拟车辆控制台  ' + service.urls.console,
      '只读运营后台    ' + service.urls.admin,
      '微信开发者工具  ' + folder,
      '在开发者工具导入以上目录。已打开时请重新编译。',
      '按 Ctrl+C 或在项目根目录运行 npm run sim:stop 保存并退出。'
    ].join('\n'));
    if (autoOpen) await showDesktop();
  } catch (err) {
    await shutdown();
    throw err;
  }
}
main().catch(err => {
  console.error(err.code === 'EADDRINUSE'
    ? '本机演练端口已占用，请检查是否已有服务在运行。'
    : '本机演练启动失败，' + err.message);
  process.exitCode = 1;
});
