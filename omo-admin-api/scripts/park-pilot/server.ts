import 'reflect-metadata';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Body, Controller, Get, HttpCode, Inject, Module, Param, Post, Req, Res } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { json, type Request, type Response, type NextFunction } from 'express';
import helmet from 'helmet';
import { PilotLedger } from './ledger';
import { Actor, PilotError, Role, check, vehicleId } from './scene';

const host = '127.0.0.1';
const secret = () => randomBytes(32).toString('base64url');
type Session = Actor & { until: number; joined: boolean };
type Invite = { scene: string; vehicle: string; expiresAt: number; code: string };

class LocalAccess {
  private sessions = new Map<string, Session>();
  private invite?: Invite;
  private streams = new Map<Response, Session>();

  constructor(readonly ledger: PilotLedger, readonly now: () => number) {}

  // Available only to the in-process exercise driver. No HTTP login, role
  // selector, real WeChat identity, admin credential or secret on disk.
  issue(role: Role, label: string) {
    check(['console', 'rider', 'admin'].includes(role) && /^fixture-[a-z0-9-]{1,40}$/.test(label),
      400, 'FIXTURE_ONLY');
    const subject = createHash('sha256').update(this.ledger.seed.run + '/' + label).digest('hex');
    const key = 'Bearer ' + secret();
    this.sessions.set(key, { subject, role, joined: role !== 'rider', until: this.now() + 1800000 });
    return key;
  }

  authenticate(req: Request, joined = true) {
    const session = this.sessions.get(req.headers.authorization ?? '');
    check(session && this.now() < session.until, 401, 'SESSION_REQUIRED');
    check(!joined || session.joined, 403, 'JOIN_REQUIRED');
    return session;
  }

  createInvite(req: Request) {
    check(this.authenticate(req).role === 'console', 403, 'ROLE_FORBIDDEN');
    this.invite = { scene: this.ledger.seed.run, vehicle: vehicleId,
      expiresAt: this.now() + 120000, code: secret() };
    return this.invite;
  }

  join(req: Request, body: Invite) {
    const session = this.authenticate(req, false);
    check(session.role === 'rider', 403, 'ROLE_FORBIDDEN');
    const i = this.invite;
    check(i && i.expiresAt > this.now() && body?.scene === i.scene && body?.vehicle === i.vehicle &&
      body?.code === i.code && body?.expiresAt === i.expiresAt && Object.keys(body).length === 4,
      403, 'INVITE_INVALID');
    session.joined = true;
    return this.ledger.state(session);
  }

  subscribe(req: Request, res: Response) {
    const actor = this.authenticate(req);
    check(this.streams.size < 32, 429, 'STREAM_LIMIT');
    const state = this.ledger.state(actor);
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    this.streams.set(res, actor);
    const timer = setTimeout(() => res.end(), actor.until - this.now());
    res.on('close', () => { clearTimeout(timer); this.streams.delete(res); });
    this.send(res, state.rev);
  }

  // A notification carries only a revision. Clients re-read their own filtered
  // projection. Slow listeners cannot queue unbounded work or block a commit.
  private send(res: Response, rev: number) {
    if (res.destroyed || !res.write('data: ' + rev + '\n\n')) res.end();
  }

  publish(rev: number) {
    for (const [res, actor] of this.streams) {
      if (this.now() >= actor.until) res.end();
      else this.send(res, rev);
    }
  }

  close() {
    for (const res of this.streams.keys()) res.end();
    this.sessions.clear();
  }
}

@Controller('pilot/v1')
class PilotController {
  constructor(@Inject(LocalAccess) private readonly access: LocalAccess) {}

  @Post('invite') @HttpCode(200)
  invite(@Req() req: Request) { return this.access.createInvite(req); }

  @Post('join') @HttpCode(200)
  join(@Req() req: Request, @Body() body: Invite) { return this.access.join(req, body); }

  @Get('state')
  state(@Req() req: Request) { return this.access.ledger.state(this.access.authenticate(req)); }

  @Get('desktop')
  desktop(@Req() req: Request) { return this.access.ledger.desktop(this.access.authenticate(req)); }

  @Get('report/:id')
  report(@Req() req: Request, @Param('id') id: string) {
    return this.access.ledger.report(this.access.authenticate(req), id);
  }

  @Get('admin/*parts')
  admin(@Req() req: Request) {
    const url = new URL(req.originalUrl, 'http://127.0.0.1');
    return { code: 'OK', data:this.access.ledger.admin(this.access.authenticate(req),
      url.pathname.slice('/pilot/v1/admin'.length), url.searchParams) };
  }

  @Get('orders/:id')
  order(@Req() req: Request, @Param('id') id: string) {
    return this.access.ledger.order(this.access.authenticate(req), id);
  }

  @Get('updates')
  stream(@Req() req: Request, @Res() res: Response) { this.access.subscribe(req, res); }

  @Post('actions') @HttpCode(200)
  action(@Req() req: Request, @Body() body: unknown) {
    const actor = this.access.authenticate(req);
    const { result, committed } = this.access.ledger.execute(actor, body, this.access.now());
    if (committed) this.access.publish(result.rev);
    return result;
  }
}

// Separate module outside src. Production AppModule never imports this adapter.
// The caller owns the SQLite handle so tests can reopen the same scene.
export async function openPilot(db: DatabaseSync, now: () => number = Date.now) {
  const access = new LocalAccess(new PilotLedger(db, now()), now);
  @Module({ controllers: [PilotController], providers: [{ provide: LocalAccess, useValue: access }] })
  class PilotModule {}
  const app = await NestFactory.create(PilotModule, { logger: false, bodyParser: false, abortOnError: false });
  app.use(helmet());
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.socket.remoteAddress !== host || req.headers.host !== host + ':' + req.socket.localPort ||
        req.headers.origin || req.headers.forwarded || Object.keys(req.headers).some(k => k.startsWith('x-forwarded-'))) {
      return res.status(403).json({ code: 'LOCAL_ONLY' });
    }
    if (req.method === 'POST' && !req.is('application/json')) {
      return res.status(415).json({ code: 'JSON_REQUIRED' });
    }
    next();
  });
  app.use(json({ limit: 4096, inflate: false }));
  app.useGlobalFilters({
    catch(error: unknown, ctx) {
      const res = ctx.switchToHttp().getResponse<Response>();
      if (res.headersSent) return res.end();
      if (error instanceof PilotError) return res.status(error.status).json({ code: error.code });
      const status = Number((error as { status?: number })?.status);
      if ([400, 404, 413, 415].includes(status)) return res.status(status).json({ code: 'BAD_REQUEST' });
      return res.status(503).json({ code: 'PILOT_UNAVAILABLE' });
    },
  });
  await app.listen(0, host);
  return {
    url: (await app.getUrl()) + '/pilot/v1',
    issue: (role: Role, label: string) => access.issue(role, label),
    close: async () => { access.close(); await app.close(); },
  };
}
