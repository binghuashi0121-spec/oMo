import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { client, command, exerciseB } from './demo';
import { openPilot } from './server';
import { vehicleId } from './scene';

async function setup(t: TestContext, path = ':memory:') {
  let wall = 1800000000000;
  const db = new DatabaseSync(path);
  const app = await openPilot(db, () => wall);
  let closed = false;
  async function close() {
    if (!closed) { closed = true; await app.close(); db.close(); }
  }
  t.after(close);
  const phone = client(app, 'rider'), web = client(app, 'admin'), driver = client(app, 'console');
  const advance = (ms: number) => { wall += ms; };
  const board = async () => {
    await phone.join(await driver.invite());
    await phone.reserve();
    return phone.act('start');
  };
  const offline = (on: boolean) => driver.act('inject', { key: 'offline', on });
  const step = (seconds: number) => driver.act('step', { ms: seconds * 1000 });
  return { app, db, phone, web, driver, advance, board, offline, step, close };
}

function localFile(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'omo-pilot-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return join(root, 'scene.sqlite');
}

test('B 行程三端同单，临停六分钟，分项一致，零实扣并释放', async t => {
  await exerciseB((await setup(t)).app);
});

test('场景码不授予身份，旧码和过期码无效，登录按现实时间到期', async t => {
  const { app, phone, driver, advance } = await setup(t);
  const invite = await driver.invite();
  assert.equal((await fetch(app.url + '/state')).status, 401);
  await phone.request('/state', undefined, 403);
  await phone.join({ ...invite, scene: 'foreign' }, 403);
  await phone.join({ ...invite, role: 'admin' }, 403);
  await phone.join({ ...invite, vehicle: 'other' }, 403);
  const next = await driver.invite();
  await phone.join(invite, 403);
  advance(120000);
  await phone.join(next, 403);
  await phone.join(await driver.invite());
  advance(1680000);
  await phone.request('/state', undefined, 401);
});

test('只允许回环同源，伪造身份、跨站、非 JSON 和超长输入均拒绝', async t => {
  const { app } = await setup(t);
  const authorization = app.issue('admin', 'fixture-web');
  assert.match(app.url, /^http:\/\/127\.0\.0\.1:\d+\/pilot\/v1$/);
  for (const header of ['origin', 'forwarded', 'x-forwarded-for']) {
    const res = await fetch(app.url + '/state', { headers: { authorization, [header]: 'untrusted' } });
    assert.equal(res.status, 403);
  }
  assert.equal((await fetch(app.url + '/state', { headers: { 'x-wx-openid': 'fixture-any' } })).status, 401);
  const post = (body: string, type: string) => fetch(app.url + '/actions', { method: 'POST', body,
    headers: { authorization, 'content-type': type } });
  assert.equal((await post('{}', 'text/plain')).status, 415);
  assert.equal((await post('{', 'application/json')).status, 400);
  assert.equal((await post(JSON.stringify({ pad: 'a'.repeat(4100) }), 'application/json')).status, 413);
});

test('运营只读，驾驶和游客权限互斥，非本人无法读取订单和行车位置', async t => {
  const { phone, driver, web, board, app } = await setup(t);
  const other = client(app, 'rider', 'fixture-another');
  await other.join(await driver.invite());
  await phone.join(await driver.invite());
  await phone.act('reserve', { vehicle: 'other' }, 403);
  const active = await board();
  const state = await other.state();
  assert.equal(state.order, null);
  assert.equal(state.vehicle.occupied, true);
  assert.equal('point' in state.vehicle, false);
  await other.request('/orders/' + active.order.id, undefined, 404);
  await other.request('/actions', command(active, 'park'), 403);
  await web.act('park', {}, 403);
  await driver.act('park', {}, 403);
  await phone.act('drive', {}, 403);
  for (const type of ['pay', 'refund', 'sendMqtt', 'reset', 'clock']) await driver.act(type, {}, 403);
  await phone.request('/actions', { ...command(active, 'park'), subject: 'spoof' }, 400);
  await phone.request('/actions', { ...command(active, 'park'), scene: 'other' }, 403);
  assert.equal((await web.state()).rev, active.rev);
});

test('100 名游客并发争车，两个独立 Nest 监听器共享一个本机库，只有一笔占用', async t => {
  const path = localFile(t);
  const a = await setup(t, path), b = await setup(t, path);
  const invites = await Promise.all([a.driver.invite(), b.driver.invite()]);
  const riders = Array.from({ length: 100 }, (_, i) =>
    client(i % 2 ? b.app : a.app, 'rider', 'fixture-rider-' + i));
  await Promise.all(riders.map((r, i) => r.join(invites[i % 2])));
  const base = await a.web.state();
  const attempts = await Promise.all(riders.map(async r => {
    const req = command(base, 'reserve', { vehicle: vehicleId });
    return r.request('/actions', req, [200, 409]);
  }));
  assert.equal(attempts.filter(r => r.order).length, 1);
  assert.equal(attempts.filter(r => r.code === 'VEHICLE_OCCUPIED').length, 99);
  assert.equal(a.db.prepare('SELECT count(*) AS n FROM pilot_orders WHERE occupied=1').get()!.n, 1);
  assert.deepEqual(await a.web.state(), await b.web.state());
});

test('相同请求重放原回执，不接受换参数、覆盖新版本或跨单控制', async t => {
  const { phone, driver, web } = await setup(t);
  const initial = await phone.join(await driver.invite());
  const reserve = command(initial, 'reserve', { vehicle: vehicleId });
  const one = await phone.request('/actions', reserve);
  const cancel = command(one, 'cancel');
  await phone.request('/actions', cancel);
  await phone.reserve();
  assert.deepEqual(await phone.request('/actions', reserve), one);
  await phone.request('/actions', { ...reserve, args: { vehicle: 'other' } }, 409);
  await phone.request('/actions', command(one, 'start'), 409);
  const newer = await phone.state();
  await driver.act('speed', { kph: 8 });
  await phone.request('/actions', command(newer, 'start'), 409);
  assert.equal((await web.request('/orders/' + one.order.id)).phase, 'cancelled');
  assert.notEqual((await web.state()).order!.id, one.order.id);
});

test('正常减速时临停从确认停稳开始，结束临停保持静止', async t => {
  const { board, driver, phone, step } = await setup(t);
  await board();
  await driver.act('drive');
  await step(10);
  const pending = await phone.act('park');
  assert.equal(pending.order.phase, 'stopping');
  const parked = await step(3);
  assert.equal(parked.order.phase, 'parked');
  assert.equal(parked.order.fee.parkingMs, 0);
  await step(61);
  const resume = await phone.act('resume');
  assert.equal(resume.order.fee.parkingMs, 61000);
  assert.equal((await step(60)).order.meters, resume.order.meters);
});

test('离线还车首次受理即停费，跨重启保单，安全恢复后只结一次', async t => {
  const path = localFile(t);
  const a = await setup(t, path);
  await a.board();
  await a.phone.act('park');
  const before = await a.step(300);
  await a.offline(true);
  await a.step(60);
  a.advance(5000);
  const request = command(before, 'returnOffline');
  const held = await a.phone.request('/actions', request);
  assert.equal(held.order.review.receivedAt, 1800000005000);
  assert.equal(held.order.fee.parkingMs, 360000);
  assert.equal(held.order.phase, 'return_pending');
  await a.step(900);
  await a.phone.act('returnOffline', {}, 409);
  await a.phone.act('end', { totalCents: held.order.fee.total, meters: 0 }, 409);
  await a.close();
  const b = await setup(t, path);
  const reload = await b.phone.join(await b.driver.invite());
  assert.deepEqual(reload.order, held.order);
  assert.deepEqual(await b.phone.request('/actions', request), held);
  assert.equal(reload.vehicle.occupied, true);
  await b.offline(false);
  await b.driver.act('drive', {}, 409);
  await b.phone.act('end', { totalCents: 0, meters: 0 }, 409);
  const settled = await b.phone.act('end', { totalCents: held.order.fee.total, meters: 0 });
  assert.equal(settled.vehicle.available, true);
  assert.equal(settled.order.settlement.total, held.order.fee.total);
  assert.equal(settled.order.settlement.durationMs, 360000);
  assert.equal(settled.order.settlement.parking, 800);
  await b.phone.reserve();
});

test('失联期间继续计时，恢复时存在无法核实的新增里程，拒绝自动放车', async t => {
  const { driver, board, step, phone, offline } = await setup(t);
  await board();
  await driver.act('drive');
  const first = await step(30);
  await offline(true);
  const lost = await step(60);
  assert.equal(lost.order.fee.durationMs, 90000);
  assert.equal(lost.order.meters, first.order.meters);
  await phone.act('returnOffline');
  const online = await offline(false);
  assert.equal(online.order.gap.uncertain, true);
  assert.equal(online.order.meters, first.order.meters);
  await phone.act('end', { totalCents: online.order.fee.total, meters: online.order.meters }, 409);
  assert.equal((await phone.state()).vehicle.occupied, true);
});

test('回执写入失败则撤销占用和订单，重试才生效', async t => {
  const { driver, phone, db } = await setup(t);
  const initial = await phone.join(await driver.invite());
  const req = command(initial, 'reserve', { vehicle: vehicleId });
  db.exec("CREATE TEMP TRIGGER fail BEFORE INSERT ON pilot_commands BEGIN SELECT RAISE(ABORT, 'fixture'); END");
  await phone.request('/actions', req, 503);
  assert.equal(db.prepare('SELECT count(*) AS n FROM pilot_orders').get()!.n, 0);
  assert.deepEqual(await phone.state(), initial);
  db.exec('DROP TRIGGER fail');
  assert.equal((await phone.request('/actions', req)).vehicle.occupied, true);
});

test('重启复算不一致时拒绝对外服务', async t => {
  const path = localFile(t);
  const a = await setup(t, path);
  await a.board();
  a.db.exec("UPDATE pilot_commands SET result='{}' WHERE rev=1");
  await a.close();
  const db = new DatabaseSync(path);
  try { await assert.rejects(openPilot(db), /REPLAY_MISMATCH/); } finally { db.close(); }
});

test('只推送新提交的版本，重连后能重新读取最新同单记录', async t => {
  const { web, driver, phone, board } = await setup(t);
  await board();
  const stream = await web.stream();
  const reader = stream.body!.getReader();
  const next = async () => Buffer.from((await reader.read()).value!).toString();
  try {
    assert.equal(await next(), 'data: 2\n\n');
    const drive = command(await driver.state(), 'drive');
    await driver.request('/actions', drive);
    assert.equal(await next(), 'data: 3\n\n');
    await driver.request('/actions', drive);
    await phone.act('park');
    assert.equal(await next(), 'data: 4\n\n');
  } finally { await reader.cancel(); }
  assert.deepEqual((await web.state()).order, (await phone.state()).order);
});

test('两个执行线程从同一空闲版本同时写库，事务保证一人获得占用', async t => {
  const { Worker } = await import('node:worker_threads');
  const file = localFile(t);
  const { web } = await setup(t, file);
  const initial = await web.state();
  const gate = new Int32Array(new SharedArrayBuffer(4));
  let ready = 0;
  const run = (label: string) => new Promise<string>((resolve, reject) => {
    const request = command(initial, 'reserve', { vehicle: vehicleId });
    const writer = new Worker(require.resolve('./writer.cjs'), { workerData: { file, label, request, gate } });
    writer.on('error', reject);
    writer.on('message', value => {
      if (value !== 'ready') resolve(value);
      else if (++ready === 2) { Atomics.store(gate, 0, 1); Atomics.notify(gate, 0); }
    });
    writer.on('exit', code => { if (code) reject(new Error('writer stopped')); });
  });
  const results = await Promise.all([run('fixture-first'), run('fixture-second')]);
  assert.deepEqual(results.sort(), ['VEHICLE_OCCUPIED', 'occupied']);
  assert.equal((await web.state()).rev, 1);
});

test('B 行程结算重开后可查，识别被篡改的历史订单快照', async t => {
  const path = localFile(t);
  const a = await setup(t, path);
  await exerciseB(a.app);
  const expected = (await a.web.state()).order;
  await a.close();
  const b = await setup(t, path);
  const refreshed = await b.phone.join(await b.driver.invite());
  assert.deepEqual(refreshed.order, expected);
  await b.phone.reserve();
  assert.deepEqual(await b.web.request('/orders/' + expected.id), expected);
  b.db.prepare("UPDATE pilot_orders SET snapshot='{}' WHERE id=?").run(expected.id);
  await b.close();
  const db = new DatabaseSync(path);
  try { await assert.rejects(openPilot(db), /ORDER_MISMATCH/); } finally { db.close(); }
});

test('重复上报不会增加里程，里程跳变不入账也不能结算', async t => {
  const { board, driver, web, step, phone } = await setup(t);
  await board();
  await driver.act('profile', { mode: 'instant' });
  await driver.act('inject', { key: 'duplicate', on: true });
  await driver.act('drive');
  const good = await step(60);
  assert.equal(good.order.meters, 200);
  assert.ok((await web.state()).counters.duplicates >= 60);
  const bad = await driver.act('inject', { key: 'jump', on: true });
  assert.equal(bad.order.meters, good.order.meters);
  await phone.act('end', { totalCents: good.order.fee.total, meters: 200 }, 409);
  assert.equal((await web.state()).vehicle.occupied, true);
});
