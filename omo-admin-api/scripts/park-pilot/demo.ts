import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Command, Role, vehicleId } from './scene';
import { openPilot } from './server';

type App = Awaited<ReturnType<typeof openPilot>>;
export function command(state: Record<string, any>, type: string, args: Command['args'] = {}): Command {
  assert.ok(typeof state.scene === 'string' && Number.isSafeInteger(state.rev) && state.vehicle);
  return { scene: state.scene, orderId: state.vehicle.occupied ? state.order?.id ?? null : null,
    rev: state.rev, requestId: randomUUID(), type, args };
}

export function client(app: App, role: Role, label = 'fixture-' + role) {
  const authorization = app.issue(role, label);
  const request = async (path: string, body?: unknown, expected: number | number[] = 200) => {
    const res = await fetch(app.url + path, { method: body === undefined ? 'GET' : 'POST',
      headers: { authorization, 'content-type': 'application/json' }, redirect: 'error',
      body: JSON.stringify(body) });
    const data = await res.json() as Record<string, any>;
    assert.ok([expected].flat().includes(res.status), path + ' ' + res.status + ' ' + (data.code ?? ''));
    return data;
  };
  const state = () => request('/state');
  return {
    request, state,
    act: async (type: string, args: Command['args'] = {}, status = 200) =>
      request('/actions', command(await state(), type, args), status),
    reserve: async (status = 200) => {
      const req = command(await state(), 'reserve', { vehicle: vehicleId });
      return request('/actions', { ...req, orderId: null }, status);
    },
    invite: () => request('/invite', {}),
    join: (invite: unknown, status = 200) => request('/join', invite, status),
    stream: () => fetch(app.url + '/updates', { headers: { authorization }, redirect: 'error' }),
  };
}

export async function exerciseB(app: App) {
  const phone = client(app, 'rider'), web = client(app, 'admin'), driver = client(app, 'console');
  await phone.join(await driver.invite());
  const booked = await phone.reserve();
  const path = '/orders/' + booked.order.id;
  assert.equal((await web.request(path)).phase, 'waiting');
  await phone.act('start');
  await driver.act('profile', { mode: 'instant' });
  await driver.act('speed', { kph: 12 });
  await driver.act('drive');
  await driver.act('step', { ms: 360000 });
  const parked = await phone.act('park');
  assert.equal(parked.order.phase, 'parked');
  await driver.act('step', { ms: 360000 });
  await phone.act('resume');
  const waiting = await driver.act('step', { ms: 120000 });
  assert.equal(waiting.vehicle.speedKph, 0);
  assert.equal(waiting.order.meters, 1200);
  await driver.act('drive');
  await driver.act('step', { ms: 360000 });
  const { order } = await driver.act('stop');
  const end = command(await phone.state(), 'end', { totalCents: order.fee.total, meters: order.meters });
  const done = await phone.request('/actions', end);
  assert.deepEqual(await phone.request('/actions', end), done);
  assert.equal(done.vehicle.available, true);
  for (const side of [phone, web, driver]) {
    assert.deepEqual(await side.request(path), done.order);
    assert.deepEqual((await side.state()).order, done.order);
  }
  const fee = done.order.settlement;
  assert.equal(fee.orderId, booked.order.id);
  const result = { durationMs: fee.durationMs, meters: fee.meters, parkingMs: fee.parkingMs,
    time: fee.time, distance: fee.distance, parking: fee.parking, total: fee.total, paid: fee.paid };
  assert.deepEqual(result, { durationMs: 1200000, meters: 2400, parkingMs: 360000,
    time: 1000, distance: 1500, parking: 800, total: 3300, paid: 0 });
  return result;
}

async function demo() {
  const db = new DatabaseSync(':memory:');
  try {
    const app = await openPilot(db);
    try {
      const result = await exerciseB(app);
      console.log('本机三个 API 客户端同单，车辆已释放。时间单位毫秒，金额单位分。');
      console.table(result);
    } finally { await app.close(); }
  } finally { db.close(); }
}

if (require.main === module) {
  demo().catch(() => { console.error('本机演练未通过，请执行 npm run park:test'); process.exitCode = 1; });
}
