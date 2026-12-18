'use strict';
const { createHash } = require('node:crypto');
const { Drive, STEP, VEHICLE, clean } = require('./drive');
const { sites, distanceMeters, nearest } = require('./routes');
const { calculateTripFees, PRICING_VERSION } = require('../../omo-mqtt-bridge/tripPricing');
const { speedToKph } = require('../../omo-mqtt-bridge/telemetryPolicy');

const RATES = [1, 2, 5, 10, 30, 60];
const MAX_CONTINUOUS_MS = 24 * 60 * 60 * 1000;
const MAX_ACTIONS = 20000;
const FAULTS = { offline: '车辆离线', low: '低电量', fault: '车辆故障', drift: '定位漂移',
  delay: '通信延迟', duplicate: '重复上报', jump: '里程跳变' };
const schemas = {
  rider: { reserve: ['vehicle'], start: [], park: [], resume: [], end: ['totalCents', 'meters'], cancel: [] },
  console: { drive: [], stop: [], speed: ['kph'], profile: ['mode'], route: ['mode', 'to?', 'entry?'],
    clock: ['paused', 'rate'], step: ['ms'], inject: ['key', 'on'], battery: ['level'] }
};
function assert(ok, message, status = 409) {
  if (!ok) throw Object.assign(new Error(message), { status });
}
const own = (obj, key) => Object.hasOwn(obj, key);
const obj = v => v && typeof v === 'object' && !Array.isArray(v);
const finite = (v, min, max) => Number.isFinite(v) && v >= min && v <= max;
const hash = v => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const copy = v => structuredClone(v);
function fields(o, keys) {
  assert(obj(o) && keys.every(k => k.endsWith('?') || own(o, k)) &&
    Object.keys(o).every(k => !k.endsWith('?') && (keys.includes(k) || keys.includes(k + '?'))), '请求字段不匹配', 400);
}
function verifyPoint(site, p) {
  fields(p, ['longitude', 'latitude']);
  assert(finite(p.longitude, -180, 180) && finite(p.latitude, -85, 85) &&
    nearest(site, p).distance <= 1000, '请选择演练路线附近 1 公里以内的位置', 400);
}
function bill(trip, now, meters) {
  const durationMs = (trip.endAt ?? now) - trip.startAt;
  const runtime = { parkingSessions: trip.sessions, isTempParking: trip.phase === 'parked' };
  const fees = calculateTripFees(durationMs, meters, runtime, trip.endAt ?? now);
  const fen = x => Math.round(x * 100);
  return { durationMs, meters, time: fen(fees.timeFee.amount), distance: fen(fees.distanceFee.amount),
    parking: fen(fees.parkingFee.amount), total: fen(fees.total), paid: 0, version: PRICING_VERSION,
    parkingMs: trip.sessions.reduce((d, p) => d + (p.endAt ?? now) - p.startAt, 0) };
}

class Simulation {
  constructor({ run, epoch, site = 'lake' }) {
    assert(own(sites, site) && Number.isSafeInteger(epoch) && epoch > 0 &&
      typeof run === 'string' && /^[a-z0-9_-]{6,40}$/i.test(run), '场景参数无效', 400);
    this.seed = { run, epoch, site };
    this.site = sites[site];
    this.vehicle = new Drive(this.site);
    this.now = epoch;
    this.rate = 1;
    this.paused = true;
    this.runningSince = null;
    this.rev = 0;
    this.orders = [];
    this.events = [];
    this.history = [];
    this.receipts = new Map();
    this.faults = Object.fromEntries(Object.keys(FAULTS).map(k => [k, false]));
    this.link = { sent: 0, accepted: 0, rejected: 0, duplicates: 0, lost: 0 };
    this.pending = [];
    this.reportedTrace = [];
    this.last = null;
    this.report();
    this.log('场景就绪', this.site.name);
  }
  get trip() { return this.orders.at(-1) ?? null; }
  get active() { return this.trip && !['completed','cancelled'].includes(this.trip.phase) ? this.trip : null; }
  get battery() { return this.faults.low ? 7 : Math.round(this.vehicle.state.electiricQuantity * 100) / 100; }
  get unsafe() {
    const f = this.faults;
    if (f.offline) return '车辆离线';
    if (f.fault) return '车辆故障';
    if (f.jump) return '里程异常';
    if (f.drift) return '定位异常';
    if (!this.last || this.now - this.last.at > 6000) return '上报过期';
    return '';
  }
  get mayPickUp() {
    return this.vehicle.stopped && !this.unsafe && !this.faults.delay && this.battery>10;
  }
  get confirmedStop() {
    return !!this.active && this.vehicle.stopped && !this.unsafe && !this.faults.delay &&
      this.last.order === this.active.id && this.last.speed === 0 && this.last.meters === this.vehicle.meters;
  }
  log(label, detail = '') {
    this.events.push({ at: this.now, label, detail, order: this.trip?.id ?? null });
  }

  // Transport is deliberately in memory. Raw samples never choose a vehicle
  // or a destination, and injected data cannot mutate the physics model.
  report() {
    const seq = ++this.link.sent;
    const f = this.faults;
    if (f.offline) { this.link.lost++; return; }
    const raw = this.vehicle.telemetry(this.now);
    const packet = { seq, at: raw.header.timestamp, device: raw.payload.ugvID,
      point: { longitude: raw.payload.longitude, latitude: raw.payload.latitude },
      meters: raw.payload.total_metre, speed: clean(speedToKph(raw.payload.speed, 'mps')),
      battery: this.battery, order: this.active?.id ?? null };
    if (f.drift) packet.point.longitude += 0.004;
    if (f.jump) packet.meters += 2500;
    this.raw = packet;
    const send = sample => {
      if (f.delay) this.pending.push({ due: this.now + 5000, sample });
      else this.receive(sample);
    };
    send(packet);
    if (f.duplicate) send(packet);
  }

  receive(p) {
    if (p.seq <= (this.seen ?? 0)) { this.link.duplicates++; return; }
    this.seen = p.seq;
    const prev = this.last;
    const dt = prev ? (p.at - prev.at) / 1000 : 0;
    const limit = 5 * dt + 0.01;
    if (p.device !== VEHICLE || p.order !== (this.active?.id ?? null) || this.faults.offline ||
        this.now - p.at > 6000 || p.at > this.now || !finite(p.meters, 0, Number.MAX_SAFE_INTEGER) ||
        !finite(p.speed, 0, 18) || !finite(p.battery, 0, 100) ||
        !finite(p.point.longitude, -180, 180) || !finite(p.point.latitude, -85, 85) ||
        (prev && (dt < 0 || p.meters < prev.meters || p.meters - prev.meters > limit ||
        distanceMeters(prev.point, p.point) > limit)) ||
        // Independent simulation ground truth is used only to reject synthetic
        // outliers after long gaps, not to substitute an unreceived report.
        p.meters > this.vehicle.meters + 0.01 ||
        distanceMeters(p.point, this.vehicle.position) > (this.now - p.at) / 1000 * 5 + 0.02) {
      this.link.rejected++;
      return;
    }
    this.link.accepted++;
    this.last = p;
    if (!this.reportedTrace.length || distanceMeters(this.reportedTrace.at(-1), p.point) >= 1) {
      this.reportedTrace.push(p.point);
      if (this.reportedTrace.length > 3000) this.reportedTrace = this.reportedTrace.filter((_,i)=>i%2===0);
    }
    const t = this.active;
    if (!t || t.startAt == null || this.unsafe) return;
    t.meters = clean(Math.max(0, p.meters - t.baseline));
    if (t.phase === 'stopping' && p.seq >= t.stopSeq && p.speed === 0 && this.vehicle.stopped) {
      t.phase = 'parked';
      // A delayed acknowledgement starts the visible parking period upon
      // confirmation. No retroactive charge for unconfirmed time.
      t.sessions.push({ startAt: this.now, endAt: null });
      this.log('停稳确认', '临停开始计时');
    }
  }

  advance(ms) {
    assert(Number.isSafeInteger(ms) && ms >= 0 && ms % STEP === 0, '时间步长无效', 400);
    const until = this.now + ms;
    const d = this.vehicle;
    while (this.now < until) {
      this.now += STEP;
      const wasMoving = !d.stopped;
      const arrived = d.step();
      if (arrived) this.log('到达目的地', '等待下一步操作');
      if (this.battery <= 10 && d.target) { d.command(0); this.log('低电量保护', '暂停行驶'); }
      while (this.pending.length && this.pending[0].due <= this.now) this.receive(this.pending.shift().sample);
      if ((this.now - this.seed.epoch) % 1000 === 0 || (wasMoving && d.stopped)) this.report();
    }
  }

  action(role, input) {
    fields(input, ['id','run','rev','order','type','args']);
    const { id, run, rev, order, type, args } = input;
    assert(own(schemas,role) && typeof type === 'string' && own(schemas[role],type), '当前窗口无权执行该操作', 403);
    fields(args, schemas[role][type]);
    assert(run === this.seed.run, '已切换演练，请刷新', 409);
    assert(typeof id === 'string' && /^[a-zA-Z0-9_-]{8,96}$/.test(id), '缺少操作编号', 400);
    const key = role + '/' + id, signature = hash(input);
    if (this.receipts.has(key)) {
      assert(this.receipts.get(key) === signature, '操作编号重复且内容不同');
      return false;
    }
    assert(rev === this.rev && order === (this.trip?.id ?? null), '演练状态已更新，请刷新后操作');
    // Keep one final pause possible, even if the last permitted action
    // started continuous playback. Room.sync must never fail on its timer.
    const finalPause = this.history.length === MAX_ACTIONS && !this.paused &&
      role === 'console' && type === 'clock' && args.paused === true;
    assert(this.history.length < MAX_ACTIONS || finalPause, '本次演练已达操作上限，请保存并重置');
    const at = this.now;
    if (role === 'rider') this.rider(type, args);
    else this.control(type, args);
    this.receipts.set(key, signature);
    this.history.push({ at, role, input: copy(input) });
    this.rev++;
    return true;
  }
  rider(type, args) {
    const t = this.active, v = this.vehicle;
    if (type === 'reserve') {
      assert(args.vehicle === VEHICLE, '仅允许本机演练车', 403);
      assert(!t && this.mayPickUp, '车辆暂不可租用');
      const id = 'OMSIM' + this.seed.run.toUpperCase() + '-' + (this.orders.length + 1);
      // A new passenger must not receive the previous passenger's route.
      this.reportedTrace = [this.last.point];
      v.trace = [v.position];
      this.orders.push({ id, vehicle: VEHICLE, phase: 'waiting', createdAt: this.now,
        startAt: null, endAt: null, meters: 0, sessions: [], settlement: null, baseline: null });
      this.log('扫码取车', '等待确认上车');
    } else {
      assert(t, '没有进行中的演练订单');
      if (type === 'start') {
        assert(t.phase === 'waiting' && this.mayPickUp && this.confirmedStop, '当前不可确认上车');
        t.startAt = this.now;
        t.phase = 'active';
        t.baseline = this.last.meters;
        this.log('确认上车', '开始计算用车时长');
      } else if (type === 'cancel') {
        assert(t.phase === 'waiting' && this.confirmedStop, '当前不可取消');
        t.endAt = this.now;
        t.phase = 'cancelled';
        this.log('取消取车', '车辆已释放');
      } else if (type === 'park') {
        assert(t.phase === 'active', '请勿重复临停');
        t.phase = 'stopping';
        t.stopSeq = this.link.sent + 1;
        v.command(0);
        this.log('收到临停请求', '等待车辆停稳确认');
      } else if (type === 'resume') {
        assert(t.phase === 'parked' && !this.unsafe && v.stopped, '车辆尚未确认停稳或状态异常');
        t.sessions.at(-1).endAt = this.now;
        t.phase = 'active';
        this.log('临停结束', '等待控制台重新起步');
      } else if (type === 'end') {
        assert(t.phase === 'active' && v.stopped, '请先停稳并结束临停');
        assert(this.confirmedStop, '缺少可信停稳或里程上报，请恢复后重试');
        // Clock ticks don't change rev. A minute boundary may have passed
        // between the visitor's last refresh and this request.
        const fee = bill(t, this.now, t.meters);
        assert(args.totalCents === fee.total && args.meters === fee.meters,
          '行程状态或金额已变化，请重新确认还车');
        t.endAt = this.now;
        t.phase = 'completed';
        t.settlement = { id: 'S-' + t.id, orderId: t.id, provider: 'demo', ...fee };
        this.log('还车完成', '车辆已释放，实际扣款 ¥0.00');
      }
    }
    this.report();
  }

  control(type, args) {
    const d = this.vehicle, t = this.active;
    if (type === 'clock') {
      assert(typeof args.paused === 'boolean' && RATES.includes(args.rate), '不支持该倍率', 400);
      if (args.paused) this.runningSince = null;
      else if (this.paused) this.runningSince = this.now;
      this.rate = args.rate;
      this.paused = args.paused;
      this.log(this.paused ? '暂停模拟' : '运行模拟', this.rate + '×');
    } else if (type === 'step') {
      assert(this.paused, '请先暂停模拟时间');
      assert(Number.isInteger(args.ms) && finite(args.ms, 1000, 3600000) && args.ms % 1000 === 0,
        '每次可推进 1 至 3600 秒', 400);
      this.advance(args.ms);
      this.log('手动推进', (args.ms / 1000) + ' 秒');
    } else if (type === 'drive') {
      assert(t?.phase === 'active' && d.stopped, '需要已上车、没有临停且车辆静止');
      assert(d.speedKph>0, '请先设置大于零的起步速度');
      assert(d.route.remaining.length, '请先选择新的目的地');
      assert(!this.unsafe && this.battery > 10, '请先恢复车辆状态');
      d.command(d.speedKph);
      this.log('起步', d.speedKph + ' km/h');
      this.report();
    } else if (type === 'stop') {
      d.command(0);
      this.log('控制台停车', '不新增业务临停');
      this.report();
    } else if (type === 'speed') {
      assert(finite(args.kph, 0, 18) && Math.abs(Math.round(args.kph * 10) - args.kph * 10) < 1e-6,
        '速度范围 0 至 18 km/h，保留一位小数', 400);
      d.speedKph = args.kph;
      if (d.target) d.command(args.kph);
      this.log('设定车速', args.kph + ' km/h');
      this.report();
    } else if (type === 'profile') {
      assert(d.stopped, '请停稳后切换变速方式');
      assert(['smooth','instant'].includes(args.mode), '变速方式无效', 400);
      d.mode = args.mode;
      this.log('变速方式', d.mode === 'smooth' ? '平滑加减速' : '即时变速');
    } else if (type === 'route') {
      assert(d.stopped, '行驶中不能改变路线，请先停稳');
      assert(['preset','direct','road'].includes(args.mode), '路线方式无效', 400);
      if (args.mode !== 'preset') verifyPoint(this.site, args.to);
      else assert(!own(args, 'to'), '预设路线不指定目的地', 400);
      if (own(args, 'entry')) {
        assert(args.mode !== 'direct', '直线模式不指定接入点', 400);
        verifyPoint(this.site, args.entry);
      }
      const route = require('./routes').plan(this.site, d.position, args.mode, args.to, args.entry);
      assert(route.distance > 0.01, '目的地与当前位置重合');
      d.leg = null;
      d.route = route;
      this.log('更新路线', ({ preset: '预设路线', direct: '自由直线', road: '沿线选点' })[args.mode] +
        ' · ' + Math.round(route.distance) + ' 米');
    } else if (type === 'inject' || type === 'battery') {
      if (type === 'battery') {
        assert(Number.isInteger(args.level) && finite(args.level, 0, 100), '电量应为 0 到 100 的整数', 400);
        d.state.electiricQuantity = args.level;
        this.log('设置电量', args.level + '%');
      } else {
        assert(typeof args.key === 'string' && own(FAULTS, args.key) && typeof args.on === 'boolean',
          '异常类型无效', 400);
        this.faults[args.key] = args.on;
        this.log(args.on ? '开启异常' : '解除异常', FAULTS[args.key]);
      }
      if (d.target && (this.unsafe || this.battery <= 10)) {
        d.command(0);
        this.log('保护停车', '等待状态恢复和人工起步');
      }
      this.report();
    }
  }

  viewOrder(t) {
    if (!t) return null;
    const fee = t.settlement ?? (t.startAt == null ? null : bill(t, this.now, t.meters));
    return { ...t, fee };
  }
  snapshot() {
    const v = this.vehicle;
    return copy({ run: this.seed.run, siteKey: this.seed.site, site: this.site, rev: this.rev,
      elapsed: this.now - this.seed.epoch, now: this.now, paused: this.paused, rate: this.rate,
      order: this.viewOrder(this.trip), occupied: !!this.active,
      available: !this.active && this.mayPickUp,
      canStart: this.active?.phase === 'waiting' && this.mayPickUp && this.confirmedStop,
      canCancel: this.active?.phase === 'waiting' && this.confirmedStop,
      canEnd: this.active?.phase === 'active' && this.confirmedStop,
      canResume: this.active?.phase === 'parked' && !this.unsafe && v.stopped,
      delayed:this.faults.delay,
      vehicle: { id: VEHICLE, point: v.position, speed: v.speed, kph: v.speedKph,
        moving: !v.stopped, profile: v.mode, battery: this.battery, meters: v.meters,
        target: clean(v.target * 3.6) },
      route: v.route, trace: v.trace, last: this.last, raw: this.raw, faults: this.faults,
      unsafe: this.unsafe, link: this.link, events: this.events.slice(-100).reverse() });
  }

  // Replay has no external effects: only this pure state machine and its inputs.
  archive() {
    const final = { vehicle: this.snapshot().vehicle, route: this.vehicle.route, orders: this.orders,
      faults: this.faults, last: this.last, link: this.link, trace: this.vehicle.trace,
      pending: this.pending, events: this.events, at: this.now, paused: this.paused, rate: this.rate };
    return copy({ schema: 2, seed: this.seed, until: this.now, history: this.history,
      orders: this.orders, events: this.events, digest: hash(final) });
  }
}
function replay(record) {
  assert([1, 2].includes(record.schema) && Array.isArray(record.history) && record.history.length <= MAX_ACTIONS + 1, '记录格式不支持');
  const sim = new Simulation(record.seed);
  for (const { at, role, input } of record.history) {
    assert(at >= sim.now && (at === sim.now || !sim.paused) && at - sim.now <= MAX_CONTINUOUS_MS, '演练时间顺序错误');
    sim.advance(at - sim.now);
    // Pre-quote archives carry no confirmation fields. Restrict this
    // compatibility path to isolated replay, never to live requests.
    if (record.schema === 1 && role === 'rider' && input.type === 'end' && obj(input.args) && !Object.keys(input.args).length) {
      const fee = sim.viewOrder(sim.trip)?.fee;
      assert(fee, '归档缺少还车前的行程');
      sim.action(role, { ...input, args: { totalCents: fee.total, meters: fee.meters } });
    } else sim.action(role, input);
  }
  assert(record.until - sim.now <= MAX_CONTINUOUS_MS, '演练时长超出范围');
  sim.advance(record.until - sim.now);
  const result = sim.archive();
  const matches = result.digest === record.digest && hash(result.orders) === hash(record.orders)
    && hash(result.events) === hash(record.events);
  return { matches, digest: result.digest, order: sim.viewOrder(sim.trip), steps: sim.history.length,
    events: result.events.length, elapsed: sim.now - sim.seed.epoch };
}
module.exports = { Simulation, replay, assert, fields, FAULTS, RATES, VEHICLE, STEP, MAX_CONTINUOUS_MS, MAX_ACTIONS };
