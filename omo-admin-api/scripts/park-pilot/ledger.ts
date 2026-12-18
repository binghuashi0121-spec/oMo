import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { Actor, PilotScene, Seed, check, commandFor, vehicleId } from './scene';

// One isolated scene per local exercise database. SQLite is a test adapter,
// never a fallback when the real PostgreSQL store is down.
export class PilotLedger {
  readonly seed: Seed;
  private cached?: PilotScene;

  constructor(private readonly db: DatabaseSync, epoch: number) {
    db.exec(`
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS pilot_scene (
        singleton INTEGER PRIMARY KEY CHECK (singleton=1), seed TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS pilot_commands (
        rev INTEGER PRIMARY KEY, subject TEXT NOT NULL, role TEXT NOT NULL,
        request_id TEXT NOT NULL, received_at INTEGER NOT NULL,
        command TEXT NOT NULL, result TEXT NOT NULL,
        UNIQUE (subject, role, request_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS pilot_orders (
        id TEXT PRIMARY KEY, scene TEXT NOT NULL, area TEXT NOT NULL, vehicle TEXT NOT NULL,
        owner TEXT NOT NULL, occupied INTEGER NOT NULL CHECK (occupied IN (0,1)),
        snapshot TEXT NOT NULL
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS pilot_occupancy
        ON pilot_orders (scene, area, vehicle) WHERE occupied=1;
      CREATE TABLE IF NOT EXISTS pilot_evidence (
        rev INTEGER PRIMARY KEY, order_id TEXT NOT NULL, record TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS pilot_event_order ON pilot_evidence (order_id, rev);
    `);
    db.prepare('INSERT OR IGNORE INTO pilot_scene VALUES (1, ?)').run(JSON.stringify({
      run: randomBytes(8).toString('hex'), site: 'lake', epoch,
    }));
    this.seed = JSON.parse(String(db.prepare('SELECT seed FROM pilot_scene').get()!.seed));
    // Fail closed on an inconsistent projection, before binding the HTTP listener.
    this.transaction(false, () => this.load());
  }

  private transaction<T>(write: boolean, run: () => T): T {
    this.db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    try {
      const result = run();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.cached = undefined; // discard all uncommitted simulator changes
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private load() {
    const scene = this.cached ?? new PilotScene(this.seed);
    const replay = new Map<string, { owner: string | null; snapshot: string }>();
    const rows = this.db.prepare('SELECT * FROM pilot_commands WHERE rev > ? ORDER BY rev').all(scene.rev);
    for (const row of rows) {
      const actor = { subject: String(row.subject), role: row.role as Actor['role'] };
      const cmd = commandFor(actor.role, JSON.parse(String(row.command)));
      const evidence = scene.apply(actor, cmd, Number(row.received_at));
      const saved = this.db.prepare('SELECT order_id, record FROM pilot_evidence WHERE rev=?').get(row.rev);
      check(evidence ? saved?.order_id === evidence.id && saved?.record === JSON.stringify(evidence) : !saved,
        503, 'EVIDENCE_MISMATCH');
      check(row.rev === scene.rev && cmd.requestId === row.request_id &&
        isDeepStrictEqual(scene.view(actor), JSON.parse(String(row.result))), 503, 'REPLAY_MISMATCH');
      if (scene.orderId) {
        replay.set(scene.orderId, { owner: scene.rider, snapshot: JSON.stringify(scene.order()) });
      }
    }
    if (!this.cached) {
      const count = this.db.prepare('SELECT count(*) AS n FROM pilot_orders').get()!.n;
      check(count === replay.size, 503, 'ORDER_MISMATCH');
    }
    for (const [id, expected] of replay) {
      const saved = this.db.prepare('SELECT * FROM pilot_orders WHERE id=?').get(id);
      check(saved && saved.scene === this.seed.run && saved.area === this.seed.site && saved.vehicle === vehicleId &&
        saved.owner === expected.owner && saved.snapshot === expected.snapshot, 503, 'ORDER_MISMATCH');
    }
    const active = this.db.prepare('SELECT id, owner FROM pilot_orders WHERE occupied=1').all();
    check(scene.occupied ? active.length === 1 && active[0].id === scene.orderId && active[0].owner === scene.rider : !active.length,
      503, 'OCCUPANCY_MISMATCH');
    this.cached = scene;
    return scene;
  }

  state(actor: Actor) {
    return this.transaction(false, () => this.load().view(actor));
  }

  desktop(actor: Actor) {
    return this.transaction(false, () => this.load().desktop(actor));
  }

  admin(actor: Actor, path: string, query: URLSearchParams) {
    return this.transaction(false, () => this.load().admin(actor, path, query));
  }

  report(actor: Actor, orderId: string) {
    check(actor.role === 'admin', 403, 'ROLE_FORBIDDEN');
    return this.transaction(false, () => {
      const scene = this.load();
      const order = { ...scene.evidenceOrder(orderId), ...this.order(actor, orderId) };
      const timeline = this.db.prepare('SELECT record FROM pilot_evidence WHERE order_id=? ORDER BY rev')
        .all(orderId).map(row => JSON.parse(String(row.record)));
      return { scene: this.seed.run, rev:scene.rev, order, timeline };
    });
  }

  order(actor: Actor, orderId: string) {
    const row = this.db.prepare('SELECT owner, snapshot FROM pilot_orders WHERE id=? AND scene=?')
      .get(orderId, this.seed.run);
    check(row && (actor.role !== 'rider' || row.owner === actor.subject), 404, 'ORDER_NOT_FOUND');
    return JSON.parse(String(row.snapshot));
  }

  execute(actor: Actor, input: unknown, receivedAt: number) {
    const cmd = commandFor(actor.role, input);
    check(cmd.scene === this.seed.run, 403, 'WRONG_SCENE');
    return this.transaction(true, () => {
      const prior = this.db.prepare(`SELECT command, result FROM pilot_commands
        WHERE subject=? AND role=? AND request_id=?`).get(actor.subject, actor.role, cmd.requestId);
      if (prior) {
        check(isDeepStrictEqual(cmd, JSON.parse(String(prior.command))), 409, 'REQUEST_ID_REUSED');
        return { result: JSON.parse(String(prior.result)), committed: false };
      }
      const scene = this.load();
      const evidence = scene.apply(actor, cmd, receivedAt);
      const result = scene.view(actor);
      if (scene.orderId && (scene.occupied || cmd.type === 'cancel' || cmd.type === 'end')) {
        this.db.prepare(`INSERT INTO pilot_orders VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET occupied=excluded.occupied, snapshot=excluded.snapshot`)
          .run(scene.orderId, this.seed.run, this.seed.site, vehicleId, scene.rider,
            Number(scene.occupied), JSON.stringify(result.order));
      }
      this.db.prepare('INSERT INTO pilot_commands VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(scene.rev, actor.subject, actor.role, cmd.requestId, receivedAt,
          JSON.stringify(cmd), JSON.stringify(result));
      if (evidence) this.db.prepare('INSERT INTO pilot_evidence VALUES (?, ?, ?)')
        .run(scene.rev, evidence.id, JSON.stringify(evidence));
      return { result, committed: true };
    });
  }
}
