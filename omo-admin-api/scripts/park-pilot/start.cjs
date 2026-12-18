'use strict';
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'../../../.local-workspace/park-pilot');
const socket=path.join(root,'stop.sock');
const desk='../../../scripts/desktop-simulator/';
const {running,listenForStop,stop}=require(desk+'stop');
async function main(){
  if(process.argv.includes('--stop')){
    if(await running(socket))await stop(socket);
    console.log('本机联调已关闭，场景数据保留。');
    return;
  }
  const {basePort,servePilot}=require('./desktop.cjs');
  async function open(){
    const warnings=await require(desk+'open').openDesktop(undefined,process.platform,basePort,root);
    warnings.forEach(x=>console.warn(x));
  }
  const show=process.argv.includes('--open');
  if(await running(socket)){
    if(show)await open();
    console.log('已保留现有联调场景。');
    return;
  }
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  const service=await servePilot({root});
  let stopServer,closing;
  function shutdown(){
    if(closing)return closing;
    stopServer?.close();
    closing=service.close().then(()=>true);
    return closing;
  }
  process.once('SIGINT',shutdown);process.once('SIGTERM',shutdown);
  try{
    await require(desk+'build-web').buildWeb(path.join(root,'web'));
    const dir=require(desk+'prepare-mini').prepareMini(service,root);
    stopServer=await listenForStop(shutdown,socket);
    console.log('驾驶控制台',service.urls.console,'\n运营后台',service.urls.admin,'\n微信开发者工具',dir);
    if(show)await open();
  }catch(e){await shutdown();throw e;}
}
main().catch(e=>{
  console.error(e.code==='EADDRINUSE'?'联调端口已被占用，未接管已有进程。':'联调服务无法启动或关闭，请检查依赖、工作目录和场景完整性。');
  process.exitCode=1;
});
