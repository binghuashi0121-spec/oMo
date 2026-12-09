import type { INestApplication } from '@nestjs/common';
import { Db } from '@cloudbase/database';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module';
import { hashToken } from '../src/auth/auth.service';
import { configureApp } from '../src/bootstrap';
import { HistoricalOrdersRepository } from '../src/database/historical-orders.repository';
import { RepositoryService } from '../src/database/repository.service';
import type { AdminUserRecord } from '../src/domain/models';

const root = '/api/admin/v1';
const archivePath = `${root}/historical-orders`;
const rawOrder = {
  _id: 'archived-trip', orderNo: 'OLD-123', scenicAreaId: 'old-scenic', scenicAreaName: '旧景区',
  vehicleNo: 'CAR-5', status: 'completed', endAt: '2026-12-06T16:00:00.000Z',
  paidAmountCents: 1500, refundedAmountCents: 0, currency: 'CNY',
  openid: 'old-openid', phone: 'old-phone', mchId: 'old-merchant', transactionId: 'old-transaction',
  paymentId: 'old-payment', _openid: 'platform-owner',
};
const publicOrder = {
  id: 'archived-trip', orderNo: 'OLD-123', scenicAreaId: 'old-scenic', scenicAreaName: '旧景区',
  vehicleNo: 'CAR-5', status: 'completed', endAt: '2026-12-06T16:00:00.000Z',
  paidAmountCents: 1500, refundedAmountCents: 0, currency: 'CNY',
};

interface DatabaseRequest {
  collectionName: string;
  query?: string;
  order?: string;
  projection?: string;
  offset?: number;
  limit?: number;
}

describe('historical order API', () => {
  let app: INestApplication;
  let rows: Record<string, unknown>[] = [rawOrder];
  const send = vi.fn(async (action: string, parameters: DatabaseRequest) => {
    if (parameters.collectionName !== 'historical_orders') throw new Error('Access outside archive collection');
    if (action === 'database.calculateDocument') return { data: { total: rows.length } };
    if (action !== 'database.getDocument') throw new Error('Unexpected archive database action');
    const filter = parameters.query ? JSON.parse(parameters.query) : undefined;
    const matched = filter?._id ? rows.filter(row => row._id === filter._id) : rows;
    // Simulate an adapter response that ignored projection to test the response allowlist too.
    return { data: { list: matched.map(row => JSON.stringify(row)) } };
  });

  beforeAll(async () => {
    vi.spyOn(Db, 'createRequest').mockReturnValue({ send });
    const db = new Db();
    const datasource = { isCloudbase: () => true, rawDatabase: () => db } as RepositoryService;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(HistoricalOrdersRepository).useValue(new HistoricalOrdersRepository(datasource)).compile();
    app = configureApp(moduleRef.createNestApplication());
    await app.init();
    const repository = moduleRef.get(RepositoryService);
    const now = new Date().toISOString();
    for (const role of ['super_admin', 'operator']) {
      await repository.createAdmin({ id: role, username: role, displayName: role, role: role as AdminUserRecord['role'],
        passwordHash: '', mustChangePassword: false, active: true, createdAt: now, updatedAt: now });
      await repository.createSession({ id: `${role}-session`, userId: role, tokenHash: hashToken(`${role}-test-token`),
        csrfToken: 'test-csrf', createdAt: now, lastSeenAt: now,
        absoluteExpiresAt: new Date(Date.now() + 60_000).toISOString(), ip: '', userAgent: '' });
    }
  });

  beforeEach(() => {
    rows = [rawOrder];
    send.mockClear();
  });

  afterAll(async () => {
    await app?.close();
    vi.restoreAllMocks();
  });

  const superAdmin = () => request(app.getHttpServer());
  const adminCookie = 'omo_admin_session=super_admin-test-token';

  it('requires an authenticated super administrator even when the browser claims all scenic areas', async () => {
    for (const path of [archivePath, `${archivePath}/${rawOrder._id}`]) {
      expect((await request(app.getHttpServer()).get(path)).status).toBe(401);
      const operator = await request(app.getHttpServer()).get(path)
        .set('Cookie', 'omo_admin_session=operator-test-token').set('x-omo-scenic-area-id', 'all');
      expect(operator.status).toBe(403);
    }
    expect(send).not.toHaveBeenCalled();
  });

  it('projects exactly the public fields and leaves unknown amounts absent', async () => {
    const list = await superAdmin().get(archivePath).set('Cookie', adminCookie);
    expect(list.status).toBe(200);
    expect(list.headers['cache-control']).toBe('private, no-store');
    expect(list.body.data).toEqual({ items: [publicOrder], total: 1, page: 1, pageSize: 20 });

    rows = [{ ...rawOrder, paidAmountCents: undefined }];
    const detail = await superAdmin().get(`${archivePath}/${rawOrder._id}`).set('Cookie', adminCookie);
    expect(detail.status).toBe(200);
    const { paidAmountCents: _unknown, ...withoutAmount } = publicOrder;
    expect(detail.body.data).toEqual(withoutAmount);
    expect((await superAdmin().get(`${archivePath}/missing`).set('Cookie', adminCookie)).status).toBe(404);
  });

  it('serializes a literal search, Shanghai day range, exact scenic filter and stable page order', async () => {
    rows = [rawOrder, { ...rawOrder, _id: 'another-trip' }];
    const response = await superAdmin().get(archivePath).set('Cookie', adminCookie).query({
      scenicAreaId: 'old-scenic', from: '2026-12-07', to: '2026-12-07', keyword: 'A.B', page: 2, pageSize: 1,
    });
    expect(response.status).toBe(200);
    const read = send.mock.calls.find(([action]) => action === 'database.getDocument')?.[1];
    expect(JSON.parse(read?.query ?? 'null')).toEqual({ $and: [
      { scenicAreaId: 'old-scenic' }, { endAt: { $gte: '2026-12-06T16:00:00.000Z' } },
      { endAt: { $lte: '2026-12-07T15:59:59.999Z' } }, { $or: [
        { orderNo: { $regularExpression: { pattern: 'A\\.B', options: 'i' } } },
        { vehicleNo: { $regularExpression: { pattern: 'A\\.B', options: 'i' } } },
      ] },
    ] });
    expect(JSON.parse(read?.order ?? 'null', (_key, value) => value?.$numberInt ? Number(value.$numberInt) : value))
      .toEqual({ endAt: -1, _id: 1 });
    expect(read).toMatchObject({ offset: 1, limit: 1 });
    const projection = JSON.parse(read?.projection ?? '{}');
    expect(Object.keys(projection).sort()).toEqual([
      '_id', 'currency', 'endAt', 'orderNo', 'paidAmountCents', 'paymentStatus', 'refundStatus',
      'refundedAmountCents', 'scenicAreaId', 'scenicAreaName', 'startAt', 'status', 'vehicleNo',
    ]);
  });

  it('rejects invalid dates and never routes archive records to live order or finance operations', async () => {
    const client = superAdmin();
    for (const query of ['from=2026-02-30', 'from=2026-12-08&to=2026-12-07', 'pageSize=101']) {
      expect((await client.get(`${archivePath}?${query}`).set('Cookie', adminCookie)).status).toBe(400);
    }
    expect((await client.get(`${root}/orders/${rawOrder._id}`).set('Cookie', adminCookie)).status).toBe(404);
    expect((await client.get(`${root}/finance/settlements/${rawOrder._id}`).set('Cookie', adminCookie)).status).toBe(404);
    const liveOrders = await client.get(`${root}/orders`).set('Cookie', adminCookie);
    expect(liveOrders.body.data.items.map((item: { id: string }) => item.id)).not.toContain(rawOrder._id);
    expect((await client.post(`${archivePath}/${rawOrder._id}/notes`).set('Cookie', adminCookie)
      .set('x-csrf-token', 'test-csrf').send({ content: '尝试写入归档' })).status).toBe(404);
    expect(send).not.toHaveBeenCalled();
  });
});
