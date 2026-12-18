const local = require('../../local');
const trace = require('./trace');
const { calculateTripFees } = require('../../tripPricing');

const phases = { waiting: '等待上车', active: '用车中', stopping: '车辆正在停车', parked: '临时停车中',
  return_pending:'还车待核查', completed: '行程已完成', cancelled: '已取消' };
function clock(ms) {
  const s = Math.floor(ms / 1000);
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map(n => String(n).padStart(2, '0')).join(':');
}
function money(fen) { return (fen / 100).toFixed(2); }
function render(s) {
  const t = s.order, v = s.vehicle;
  if (v.id !== local.vehicle || t && t.vehicle !== local.vehicle) throw Error('请重新核对本机模拟车');
  const phase = t ? t.phase : '';
  const f = t && t.fee;
  if (f) {
    const end = t.review ? t.review.cutoff : t.endAt == null ? s.now : t.endAt;
    const check = calculateTripFees(end - t.startAt, t.meters,
      { parkingSessions:t.sessions,isTempParking:phase==='parked' },end);
    if (Math.round(check.total*100)!==f.total || Math.round(check.timeFee.amount*100)!==f.time ||
      Math.round(check.distanceFee.amount*100)!==f.distance || Math.round(check.parkingFee.amount*100)!==f.parking ||
      f.paid!==0 || phase==='completed' && (!t.settlement || t.settlement.orderId!==t.id ||
        t.settlement.provider!=='demo' || t.settlement.paid!==0)) throw Error('模拟结算未核对，暂停显示金额');
  }
  const sessions=t?t.sessions:[];
  const current=phase==='parked'?s.now-sessions[sessions.length-1].startAt:0;
  const hidden=!v.point;
  return { scene:s.run, vehicle:v.id, site:s.site.name, phase, status:hidden?'车辆已被占用':phases[phase]||'扫码用车',
    paused:s.paused, rate:s.rate, available:s.available, blocked:s.unsafe, canEnd:s.canEnd,
    canStart:s.canStart,canCancel:s.canCancel,canResume:s.canResume,delayed:s.delayed,low:v.battery<=10,
    hidden, pilot:!!s.pilot, canRequestReturn:!!s.canRequestReturn,
    uncertain:!!(t&&t.gap&&t.gap.uncertain), cutoff:t&&t.review?clock(t.review.cutoff-t.startAt):'',
    elapsed:clock(s.elapsed||0), reviewed:!!(t&&t.review),
    ready:true, orderNo:t?t.id:'', speed:hidden?'—':v.speed.toFixed(1), battery:hidden?'—':Math.round(v.battery),
    position:hidden?'其他游客用车中，位置已隐藏':v.point.longitude.toFixed(5)+'° E  ·  '+v.point.latitude.toFixed(5)+'° N',
    detail: f ? {duration:clock(f.durationMs),km:(f.meters/1000).toFixed(3),parking:clock(f.parkingMs),
      current:clock(current), count:sessions.length,time:money(f.time),distance:money(f.distance),
      extra:money(f.parking),total:money(f.total),paid:money(f.paid)} : null };
}

Page({
  data:{ready:false, offline:false, error:'', working:false, typed:'', confirm:false, dismissed:false, vehicle:local.vehicle,showMap:false},
  onLoad(){
    const account=wx.getAccountInfoSync().miniProgram;
    const platform=typeof wx.getDeviceInfo==='function'?wx.getDeviceInfo().platform:wx.getSystemInfoSync().platform;
    this.allowed=platform==='devtools' && account.envVersion==='develop' && account.appId===local.appId &&
      /^http:\/\/127\.0\.0\.1:\d+$/.test(local.endpoint);
    if(!this.allowed)this.setData({error:'本预览仅限指定 AppID 的微信开发者工具。'});
    this.nonce=Date.now().toString(36)+'_'+Math.random().toString(36).slice(2);
    this.seq=0;
  },
  onShow(){
    if(!this.allowed)return;
    clearInterval(this.timer);
    this.visible=true;
    this.refresh();
    this.timer=setInterval(()=>this.refresh(),700);
  },
  onHide(){this.visible=false;clearInterval(this.timer);},
  onUnload(){this.closed=true;clearInterval(this.timer);},
  async request(input){
    if(!this.allowed)throw Error('本地身份未就绪');
    if(local.pilot&&!this.access){
      this.access=await new Promise((resolve,reject)=>wx.request({
        url:local.endpoint+'/sim/session',method:'POST',timeout:3500,data:{},
        header:{'content-type':'application/json','x-omo-preview':local.appId},
        success:r=>r.statusCode===200&&r.data.access?resolve(r.data.access):reject(Error('游客连接失败，请刷新')),
        fail:()=>reject(Error('无法连接本机联调服务'))
      }));
    }
    return new Promise((resolve,reject)=>{
      if(!this.allowed)return reject(Error('本地身份未就绪'));
      wx.request({
        url:local.endpoint+(input?'/sim/action':'/sim/state'),method:input?'POST':'GET',
        header:{'content-type':'application/json','x-omo-local':this.access||local.access},timeout:3500,
        data:input||{},
        success:res=>{
          if(res.statusCode===200 && res.data && res.data.run)return resolve(res.data);
          if(local.pilot&&res.statusCode===403)this.access=null;
          const err=Error(!local.pilot&&res.statusCode===403?'本机演练凭据已更新，请在微信开发者工具中重新编译':
            (res.data&&res.data.message)||'本机服务未就绪，请刷新');
          err.status=res.statusCode;
          reject(err);
        },
        fail:()=>reject(Error('无法连接本机演练，请检查模拟服务并刷新'))
      });
    });
  },
  present(s){
    if(this.closed)return;
    if(this.state&&s.run===this.state.run&&s.rev<this.state.rev)return;
    const next=render(s);
    if(!this.state || next.orderNo!==this.data.orderNo || this.state.run!==s.run) {
      next.showMap=false;
      this.layer=null;
    }
    if(!this.state || this.state.run!==s.run || next.orderNo!==this.data.orderNo || this.data.phase!==next.phase) {
      Object.assign(next,{confirm:false,dismissed:false,error:'',typed:''});
    }
    if(this.data.confirm && (!next.canEnd || next.orderNo!==this.data.orderNo ||
      !s.order || s.order.meters!==this.state.order.meters ||
      s.order.fee.total!==this.state.order.fee.total)) {
      next.confirm=false;
      next.error='行程状态或金额已变化，请重新确认还车';
    }
    if(this.data.offline)next.error='';
    if(this.unconfirmed){
      if(s.run===this.unconfirmed.run && s.order && s.order.id===this.unconfirmed.order){
        next.error=['completed','return_pending'].includes(s.order.phase)?'':
          '已恢复连接，未查到已受理的还车记录。请核对费用后重新申请。';
      }
      this.unconfirmed=null;
    }
    this.state=s;
    this.setData({...next,offline:false},()=>this.drawTrace());
  },
  toggleMap(){
    this.layer=null;
    this.setData({showMap:!this.data.showMap},()=>this.drawTrace());
  },
  drawTrace(){
    if(this.closed||!this.data.showMap||!this.state||this.data.dismissed)return;
    if(this.layer){
      const {node,width,height}=this.layer;
      trace.draw(node,width,height,this.state);
      return;
    }
    wx.createSelectorQuery().in(this).select('#route-canvas').fields({node:true,size:true}).exec(res=>{
      if(this.closed||!this.data.showMap||!res||!res[0]||!res[0].node)return;
      const view=res[0];
      view.node.width=view.width*2;
      view.node.height=view.height*2;
      this.layer=view;
      this.drawTrace();
    });
  },
  async refresh(){
    if(!this.allowed||this.closed||this.reading||this.data.working)return;
    this.reading=true;
    const seq=this.seq;
    try{
      const s=await this.request();
      if(!this.closed&&seq===this.seq)this.present(s);
    }catch(e){
      if(!this.closed&&seq===this.seq)this.setData({offline:true,error:e.message});
    }finally{this.reading=false;}
  },
  async mutate(type,args={}){
    if(!this.state||this.data.working||this.data.offline||this.closed)return;
    const s=this.state;
    const id=this.nonce+'_'+(++this.seq);
    this.setData({working:true,error:'',confirm:false});
    try{
      // The operator can change the clock or speed profile between polls.
      // Refresh the revision, but never transfer an intent to a different
      // scene, order or parking interval. A server conflict is not retried.
      const fresh=await this.request();
      if(this.closed)return;
      const before=s.order,after=fresh.order;
      const same=s.run===fresh.run && (before?after && before.id===after.id &&
        before.phase===after.phase && before.sessions.length===after.sessions.length:!after);
      this.present(fresh);
      if(!same)throw Error('订单状态已更新，请确认后再操作');
      if(type==='end' && (!fresh.canEnd || before.fee.total!==after.fee.total ||
        before.meters!==after.meters))throw Error('行程状态或金额已变化，请重新确认还车');
      const input={id,run:fresh.run,rev:fresh.rev,order:after&&(!local.pilot||fresh.occupied)?after.id:null,type,args};
      let next;
      try{ next=await this.request(input); }
      catch(e){
        if(local.pilot&&['returnOffline','end'].includes(type)&&(!e.status||e.status>=500)){
          this.unconfirmed=input;
          this.setData({offline:true,error:'还车结果待确认，恢复连接后将自动核对原单。'});
          return;
        }
        if(e.status)throw e;
        // Reuse the identical request on a lost response. Never create a new order on retry.
        next=await this.request(input);
      }
      this.present(next);
    }catch(e){
      if(!this.closed)this.setData({error:e.message});
    }finally{
      if(!this.closed)this.setData({working:false});
    }
  },
  typeCode(e){this.setData({typed:String(e.detail.value).trim().toUpperCase(),error:''});},
  fill(){this.setData({typed:local.vehicle,error:''});},
  scan(){
    if(!this.allowed||this.closed||this.scanning||this.data.working||this.data.offline||
      !this.state||!this.state.available)return;
    const scene=this.state.run,order=this.data.orderNo;
    this.scanning=true;
    wx.scanCode({onlyFromCamera:true,scanType:['qrCode'],success:res=>{
      this.scanning=false;
      if(this.closed)return;
      if(scene!==this.state.run||order!==this.data.orderNo||!this.state.available){
        this.setData({error:'扫码期间演练已更新，请重新确认车号'});
        return;
      }
      const vehicle=String(res.result||'').trim().toUpperCase();
      if(vehicle!==local.vehicle){
        this.setData({typed:'',error:'只可选择本次本机模拟车'});
        return;
      }
      this.setData({typed:vehicle});
      return this.reserve();
    },fail:()=>{
      this.scanning=false;
      if(!this.closed&&scene===this.state.run)this.setData({error:'未识别二维码，请在本机输入模拟车号'});
    }});
  },
  reserve(){
    if(this.data.typed!==local.vehicle){this.setData({error:'只可选择本次本机模拟车'});return;}
    return this.mutate('reserve',{vehicle:local.vehicle});
  },
  start(){return this.mutate('start');},
  cancel(){return this.mutate('cancel');},
  requestReturn(){
    if(this.data.canRequestReturn&&!this.data.offline&&!this.data.working)return this.mutate('returnOffline');
  },
  toggleParking(){
    if(!['active','parked'].includes(this.data.phase))return;
    return this.mutate(this.data.phase==='parked'?'resume':'park');
  },
  async askEnd(){
    if(!this.data.canEnd||this.data.working||this.data.offline||this.closed)return;
    const id=this.data.orderNo,run=this.state.run;
    this.seq++;
    this.setData({working:true,error:''});
    try {
      const fresh=await this.request();
      if(this.closed)return;
      this.present(fresh);
      if(fresh.canEnd && fresh.run===run && fresh.order.id===id)this.setData({confirm:true});
      else this.setData({error:'最新上报不满足还车条件，请确认车辆已停稳'});
    }catch(e){
      if(!this.closed)this.setData({error:e.message});
    }finally{if(!this.closed)this.setData({working:false});}
  },
  keep(){this.setData({confirm:false});},
  end(){
    if(!this.data.canEnd||!this.data.confirm)return;
    const fee=this.state.order.fee;
    return this.mutate('end',{totalCents:fee.total,meters:fee.meters});
  },
  again(){this.layer=null;this.setData({dismissed:true,typed:'',error:'',showMap:false});},
  clearError(){this.setData({error:''});this.refresh();}
});
