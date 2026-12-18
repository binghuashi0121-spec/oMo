import { onMounted, onUnmounted, shallowRef, ref } from 'vue';
const config = JSON.parse(atob(document.querySelector('meta[name="omo-local"]').content));
if (location.hostname !== '127.0.0.1' || !/^http:\/\/127\.0\.0\.1:\d+$/.test(config.admin)) {
  throw Error('仅限本机演练');
}
export const adminUrl = config.admin;
export const virtualNow = ref(0);
export async function request(path, body) {
  if (!path.startsWith('/sim/') && !path.startsWith('/api/admin/v1/')) throw Error('不支持此路径');
  if (body && config.role !== 'console') throw Error('运营后台为只读');
  const response = await fetch(path, {
    method: body ? 'POST' : 'GET', credentials:'omit', mode:'same-origin', redirect:'error',
    headers:{'x-omo-local':config.key,'Content-Type':'application/json'},
    signal:AbortSignal.timeout(4500),body:JSON.stringify(body)
  });
  const value = await response.json();
  if (!response.ok) throw Object.assign(Error(value.message || '读取失败'),{status:response.status});
  return value;
}

export function useScene(role) {
  if (role !== config.role) throw Error('演练角色不匹配');
  const s = shallowRef(null), busy = ref(false), error = ref(''), lost = ref('');
  let reading = false, seq = 0, timer, expired = false;
  const apply = value => {
    if (!value.run || value.vehicle.id !== 'OMO_SIM_LOCAL_01') throw Error('请检查本地演练车号');
    if (value.run === s.value?.run && value.rev < s.value.rev) return;
    if (value.run !== s.value?.run) error.value = '';
    s.value = value;
    virtualNow.value = value.now;
    lost.value = '';
  };
  async function refresh() {
    if (reading || busy.value || expired) return;
    reading = true;
    const snapshot = seq;
    try {
      const value = await request('/sim/state');
      if (snapshot === seq) apply(value);
    } catch(e) {
      if (snapshot === seq) {
        expired = e.status === 403;
        lost.value = expired ? '本机服务已重启，请重新连接以载入新场景。' : '连接中断，正在重连。显示上次收到的数据。';
      }
    } finally { reading = false; }
  }
  function reconnect() {
    // A fresh GET of the page supplies the role for this process. Never
    // copy a command or an in-progress confirmation into the new scene.
    if (expired) window.location.reload();
    else void refresh();
  }
  async function submit(path, input) {
    if (busy.value || lost.value || !s.value) return false;
    busy.value = true;
    error.value = '';
    seq++;
    try {
      let next;
      try { next = await request(path,input); }
      catch (e) {
        if (e.status || path !== '/sim/action') throw e;
        next = await request(path,input);
      }
      apply(next);
      return true;
    } catch(e) {
      error.value = e.status ? e.message : '操作结果未确认，请检查本机服务后重试。';
      return false;
    } finally {
      busy.value = false;
      void refresh();
    }
  }
  function act(type,args={}) {
    const { run, rev, order } = s.value;
    return submit('/sim/action', {run, rev, order:s.value.pilot&&!s.value.occupied?null:order?.id ?? null, type, args, id:crypto.randomUUID()});
  }
  onMounted(()=>{
    void refresh();
    timer=setInterval(refresh,role==='console'?300:500);
    document.addEventListener('visibilitychange',refresh);
  });
  onUnmounted(()=>{clearInterval(timer);document.removeEventListener('visibilitychange',refresh);seq++;});
  return { s, busy, error, lost, act, submit, reconnect };
}

export function duration(ms) {
  const n=Math.floor(Math.max(0,ms)/1000);
  return [Math.floor(n/3600),Math.floor(n/60)%60,n%60].map(x=>String(x).padStart(2,'0')).join(':');
}
export function dateTime(ms) {
  return new Date(ms + 8*3600000).toISOString().slice(11,19);
}
export const price = amount => '¥' + (amount/100).toFixed(2);
export const phaseNames = {waiting:'待上车', active:'用车中', stopping:'等待停稳', parked:'临时停车', cancelled:'已取消', return_pending:'还车待核查',completed:'已完成'};
export const problems = {
  offline:['车辆离线','中断心跳并保护停车'],
  low:['低电量','电量上报为 7%，禁止起步'],
  fault:['车辆故障','保护停车并保留订单'],
  drift:['定位漂移','经度偏移，拒收异常位置'],
  delay:['通信延迟','延迟 5 秒送达上报'],
  duplicate:['重复上报','同一条消息发送两次'],
  jump:['里程跳变','上报里程多出 2.5 公里']
};
