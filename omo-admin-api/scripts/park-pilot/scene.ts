// Only the offline physics and pricing code is imported. No Bridge, cloud SDK or
// desktop HTTP server is started, and no driver can supply a device address.
const { Simulation, VEHICLE, fields } = require('../../../scripts/desktop-simulator/simulation');
const { adminRead } = require('../../../scripts/desktop-simulator/admin');

export type Role = 'rider' | 'admin' | 'console';
export type Actor = { role: Role; subject: string };
export type Seed = { run: string; epoch: number; site: 'lake' };
export type Command = {
  scene: string;
  requestId: string;
  orderId: string | null;
  rev: number;
  type: string;
  args: Record<string, unknown>;
};
export const vehicleId: string = VEHICLE;

export class PilotError extends Error {
  constructor(public status: number, public code: string) { super(code); }
}

export function check(ok: unknown, status: number, code: string): asserts ok {
  if (!ok) throw new PilotError(status, code);
}

function exact(input: unknown, keys: string[]) {
  try { fields(input, keys); } catch { throw new PilotError(400, 'BAD_FIELDS'); }
}

const actions: Record<Role, string[]> = {
  rider: ['reserve', 'start', 'park', 'resume', 'end', 'cancel', 'returnOffline'],
  admin: [],
  console: ['drive', 'stop', 'speed', 'profile', 'step', 'inject', 'battery', 'route'],
};

export function commandFor(role: Role, input: unknown): Command {
  exact(input, ['scene', 'requestId', 'orderId', 'rev', 'type', 'args']);
  const c = input as Command;
  check(actions[role].includes(c.type), 403, 'ROLE_FORBIDDEN');
  check(typeof c.requestId === 'string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(c.requestId) &&
    Number.isSafeInteger(c.rev) && c.rev >= 0 && typeof c.scene === 'string' &&
    (c.orderId === null || typeof c.orderId === 'string'), 400, 'BAD_COMMAND');
  if (c.type === 'returnOffline') exact(c.args, []);
  return c;
}

type Review = { cutoff: number; receivedAt: number; lastSeq: number };
type Gap = { at: number; lastMeters: number; uncertain: boolean };

// The service owns the clock. This first exercise runs paused with explicit
// whole-second steps. Authentication and the receipt timestamp use wall time.
export class PilotScene {
  private readonly sim;
  private owner: string | null = null;
  private pending: Review | null = null;
  private gap: Gap | null = null;
  rev = 0;

  constructor(readonly seed: Seed) {
    this.sim = new Simulation(seed);
  }

  get occupied(): boolean { return !!this.sim.active; }
  get now(): number { return this.sim.now; }
  get orderId(): string | null { return this.sim.trip?.id ?? null; }
  get rider(): string | null { return this.owner; }

  order() {
    const t = this.sim.trip;
    if (!t) return null;
    // A new sample received after a gap cannot silently add chargeable meters.
    const meters = this.gap ? this.gap.lastMeters : t.meters;
    const order = this.sim.viewOrder({ ...t, meters });
    return {
      id: t.id, vehicleId, phase: t.phase, meters, startedAt: t.startAt,
      endedAt: t.phase === 'return_pending' ? null : t.endAt,
      fee: order.fee, settlement: t.settlement, review: this.pending,
      gap: this.gap, simulated: true,
    };
  }

  view(actor: Actor) {
    const s = this.sim;
    const allowed = actor.role !== 'rider' || actor.subject === this.owner;
    const p = s.last;
    return {
      scene: this.seed.run, scenicAreaId: this.seed.site, rev: this.rev, at: this.now,
      vehicle: { id: vehicleId, available: !s.active && s.mayPickUp, occupied: !!s.active,
        offline: s.faults.offline, unsafe: s.unsafe, seq: p.seq, reportedAt: p.at,
        ...(allowed || !s.active ? { point: p.point, speedKph: p.speed, battery: p.battery } : {}) },
      order: allowed ? this.order() : null,
      ...(actor.role === 'console' ? { stopped: s.vehicle.stopped, faults: s.faults } : {}),
      ...(actor.role === 'admin' ? { counters: s.link } : {}),
    };
  }

  private details(t: any) {
    if (!t) return null;
    const order = t === this.sim.trip ? this.order() : this.sim.viewOrder(t);
    return { ...t, ...order, startAt: t.startAt, endAt: t.phase === 'return_pending' ? null : t.endAt };
  }

  // The regular API keeps its compact, replayable receipt. Only authenticated
  // previews receive these presentation fields, never a second simulation.
  desktop(actor: Actor) {
    const s = this.sim, v = s.snapshot();
    const owner = actor.role !== 'rider' || actor.subject === this.owner;
    const visible = owner || !v.occupied;
    v.rev = this.rev;
    v.pilot = true;
    v.order = owner ? this.details(s.trip) : null;
    v.canEnd = owner && !this.gap && (v.canEnd || (s.active?.phase === 'return_pending' &&
      s.confirmedStop && s.last.seq > this.pending!.lastSeq));
    v.canRequestReturn = !!(owner && s.faults.offline && s.active?.startAt != null && !this.pending);
    v.canStart &&= owner;
    v.canResume &&= owner && !this.gap;
    v.canCancel &&= owner;
    if (actor.role !== 'console') {
      const { point, meters, speed, battery } = s.last;
      v.vehicle = visible ? { id: vehicleId, point, meters, speed, battery } : { id: vehicleId };
      delete v.route;
      delete v.raw;
      v.trace = owner ? s.reportedTrace : [];
    }
    if (actor.role === 'rider') {
      for (const key of ['events', 'faults', 'last', 'link']) delete v[key];
    }
    if (actor.role === 'admin') {
      v.orders = s.orders.map((t: any) => ({ id:t.id, phase:t.phase })).reverse();
    }
    return v;
  }

  admin(actor: Actor, path: string, query: URLSearchParams) {
    check(actor.role === 'admin', 403, 'ROLE_FORBIDDEN');
    const s = this.sim;
    // The legacy list adapter must use the frozen fee and confirmed distance.
    const facade = Object.create(s);
    facade.orders = s.orders.map((t: any) => this.details(t));
    facade.viewOrder = (t: any) => t;
    return adminRead(facade, path, query);
  }

  evidenceOrder(id: string) {
    const t = this.sim.orders.find((o: any) => o.id === id);
    check(t, 404, 'ORDER_NOT_FOUND');
    return this.details(t);
  }

  apply(actor: Actor, cmd: Command, receivedAt: number) {
    const s = this.sim;
    const prev = s.active;
    const firstEvent = s.events.length;
    const lost = s.faults.offline;
    const uncertain = this.gap?.uncertain;
    const tWasPending = !!this.gap && !!this.pending;
    this.change(actor, cmd, receivedAt);
    if (!prev && !s.active) return null;
    if (cmd.type === 'returnOffline') s.log('还车申请已受理', '停止新增费用，车辆继续占用');
    if (lost && !s.faults.offline) s.log('通信恢复', '重新核对里程和停稳上报');
    if (this.pending && !this.gap && tWasPending && s.confirmedStop && s.last.seq > this.pending.lastSeq)
      s.log('停稳核验通过', '本单里程一致，等待原游客确认还车');
    if (!uncertain && this.gap?.uncertain) s.log('里程待核查', '未确认的增量不计费，禁止自动放车');
    const t = this.details(s.trip);
    // The vehicle meter is cumulative across rentals. Normalize samples
    // against this order's pickup baseline before comparing distances.
    const sample = (p: any) => !p || p.order !== t.id ? null : {
      seq:p.seq, at:p.at, point:p.point, speed:p.speed, battery:p.battery,
      odometer:p.meters, meters:t.baseline == null ? null : Math.round((p.meters-t.baseline)*1e6)/1e6,
    };
    const accepted = sample(s.last), reported = sample(s.raw);
    return { id:t.id, rev:this.rev, at:this.now, receivedAt, actor:actor.role, action:cmd.type,
      phase:t.phase, accepted, reported, offline:s.faults.offline, unsafe:s.unsafe,
      gap:this.gap ? { ...this.gap } : null, confirmedMeters:t.meters, fee:t.fee,
      events:s.events.slice(firstEvent).map(({at,label,detail}:any)=>({at,label,detail})) };
  }

  private change(actor: Actor, cmd: Command, receivedAt: number) {
    const s = this.sim;
    const t = s.active;
    const { type, args } = cmd;
    check(cmd.scene === this.seed.run, 403, 'WRONG_SCENE');
    if (type === 'reserve') {
      exact(args, ['vehicle']);
      check(args.vehicle === vehicleId && cmd.orderId === null, 403, 'WRONG_TARGET');
      check(!t, 409, 'VEHICLE_OCCUPIED');
    } else {
      check(cmd.orderId === (t?.id ?? null), 409, 'ORDER_CHANGED');
      if (actor.role === 'rider') check(t && this.owner === actor.subject, 403, 'NOT_OWNER');
    }

    // An offline transition can itself invalidate the last displayed revision.
    // Accept only the owner's still-active order, never a stale target or future version.
    if (type === 'returnOffline') {
      check(cmd.rev <= this.rev && t.startAt !== null && s.faults.offline && !this.pending,
        409, 'OFFLINE_RETURN_UNAVAILABLE');
      this.pending = { cutoff: this.now, receivedAt, lastSeq: s.last.seq };
      if (t.phase === 'parked') t.sessions.at(-1).endAt = this.now;
      // The desktop pricing function uses endAt as the fee cutoff. Until a
      // separate safe confirmation this reservation remains in the active set.
      t.endAt = this.now;
      t.phase = 'return_pending';
      this.rev++;
      return;
    }

    check(cmd.rev === this.rev, 409, 'STALE_REVISION');
    if (this.pending && t) {
      check(['step', 'inject', 'stop', 'end'].includes(type), 409, 'RETURN_PENDING');
      if (type === 'end') {
        check(s.confirmedStop && s.last.seq > this.pending.lastSeq && !this.gap,
          409, 'RETURN_NEEDS_REVIEW');
        // Preserve the original cutoff during price validation. The simulator
        // sets the actual completion time only when the safe end succeeds.
        t.phase = 'active';
      }
    }
    if (this.gap) {
      check(!['drive', 'resume', 'end'].includes(type), 409, 'MILEAGE_UNVERIFIED');
    }
    const wasOffline = s.faults.offline;
    const meters = t?.meters;
    try {
      s.action(actor.role, { id: 'pilot_action_' + this.rev, run: this.seed.run, rev: s.rev,
        order: this.orderId, type, args });
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (status === 400 || status === 403 || status === 409) throw new PilotError(status, 'INVALID_ACTION');
      throw error;
    }
    if (type === 'reserve') {
      this.owner = actor.subject;
      this.gap = null;
      this.pending = null;
    }
    if (t && t.startAt !== null && !wasOffline && s.faults.offline) {
      this.gap ??= { at: this.now, lastMeters: meters, uncertain: false };
    }
    if (this.gap && !s.faults.offline && s.confirmedStop) {
      if (s.active.meters === this.gap.lastMeters) this.gap = null;
      else this.gap.uncertain = true;
    }
    this.rev++;
  }
}
