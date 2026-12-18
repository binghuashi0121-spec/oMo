'use strict';

// Stop only this workspace's foreground simulator. No HTTP administration
// endpoint and no signalling a process by a possibly stale PID.
const net=require('node:net');
const fs=require('node:fs');
const path=require('node:path');
const {DATA}=require('./room');
const socket=path.join(DATA,'stop.sock');
const command='OMO_DESKTOP_SAVE_AND_CLOSE\n';
const probe='OMO_DESKTOP_READY\n';

async function listenForStop(shutdown,file=socket) {
  // Called only after the three exclusive HTTP ports have been acquired.
  const old=fs.lstatSync(file,{throwIfNoEntry:false});
  if(old?.isSocket()&&old.uid===process.getuid()){
    const live=await new Promise((resolve,reject)=>{
      const probe=net.createConnection(file);
      probe.on('connect',()=>{probe.destroy();resolve(true);});
      probe.on('error',err=>err.code==='ECONNREFUSED'?resolve(false):reject(err));
    });
    if(live)throw Error('工作区已有模拟器在运行。');
    fs.unlinkSync(file);
  }
  const srv=net.createServer(connection=>{
    connection.setTimeout(1500,()=>connection.destroy());
    connection.on('error',()=>connection.destroy());
    connection.once('data',async data=>{
      if(data.toString()===probe){connection.end('READY');return;}
      if(data.toString()!==command){connection.destroy();return;}
      connection.setTimeout(0);
      const saved=await shutdown();
      connection.end(saved?'OK':'ERR');
    });
  });
  await new Promise((resolve,reject)=>{
    srv.once('error',reject);
    srv.listen(file,resolve);
  });
  fs.chmodSync(file,0o600);
  return srv;
}

function exchange(file,request){
  return new Promise((resolve,reject)=>{
    const socket=net.createConnection(file);
    let reply='';
    socket.setTimeout(10000,()=>socket.destroy(Error('等待本机演练响应超时')));
    socket.once('error',reject);
    socket.once('connect',()=>socket.write(request));
    socket.on('data',d=>{reply+=d.toString();});
    socket.on('end',()=>resolve(reply));
  });
}
async function stop(file=socket){
  if(await exchange(file,command)!=='OK')throw Error('未确认归档成功，请查看服务窗口。');
}
async function running(file=socket) {
  try {
    const stat=fs.lstatSync(file);
    if(!stat.isSocket() || stat.uid!==process.getuid() || (stat.mode&0o077)!==0)
      throw Error('本机演练通道不符合当前用户的访问要求。');
    if(await exchange(file,probe)!=='READY')throw Error('未确认模拟器已启动。');
    return true;
  } catch(e) {
    if(['ENOENT','ECONNREFUSED'].includes(e.code))return false;
    throw e;
  }
}
if(require.main===module)stop().then(()=>console.log('本机演练已保存并关闭。')).catch(e=>{
  if(['ENOENT','ECONNREFUSED'].includes(e.code))console.log('当前没有本项目的演练服务在运行。');
  else{console.error(e.message);process.exitCode=1;}
});
module.exports={listenForStop,stop,running};
