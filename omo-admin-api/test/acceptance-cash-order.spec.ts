import type { Request } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { FinanceController } from '../src/business/finance.controller';
import type { FinanceService } from '../src/business/finance.service';
import { RepositoryService } from '../src/database/repository.service';

type Document = Record<string, unknown>;
const base = {
  _id: 'p', outTradeNo: 'ACCEPT-1', provider: 'wechat', kind: 'payment_acceptance',
  scenicAreaId: 'payment_acceptance', status: 'success', payerAmountFen: 100, amountFen: 100, transactionId: 'wx-id',
};

function setup(payments: Document[] = [base]) {
  const rows: Record<string, Document[]> = {
    payment_orders: payments,
    payment_refunds: [
      { paymentId: 'p', scenicAreaId: 'other-area' }, { paymentId: 'other-payment', scenicAreaId: 'payment_acceptance' },
    ],
  };
  const collection = vi.fn((name: string) => ({
    where(condition: Document) {
      const matches = rows[name].filter(row => Object.entries(condition).every(([key, value]) => row[key] === value));
      return { skip: (start: number) => ({ limit: (size: number) => ({ get: async () => ({ data: matches.slice(start, start + size) }) }) }) };
    },
  }));
  const repo = new RepositoryService();
  Object.assign(repo, { driver: 'cloudbase', db: { collection } });
  return { collection, controller: new FinanceController(repo, {} as FinanceService) };
}

const admin = { scenicScope: 'all', adminUser: { role: 'super_admin' } } as Request;

describe('exact finance acceptance read', () => {
  it('finds a matching scoped WeChat acceptance order beyond the ledger overview limit', async () => {
    const unrelated = Array.from({ length: 220 }, (_, i) => ({ ...base, outTradeNo: `earlier-${i}` }));
    const { controller, collection } = setup([...unrelated, { ...base, kind: 'deposit' }, { ...base, provider: 'demo' }, base]);
    const row = await controller.acceptanceOrder(base.outTradeNo, { scenicAreaId: 'all' }, admin);
    expect(row).toMatchObject({ outTradeNo: base.outTradeNo, payerAmountFen: 100, refunds: [] });
    expect(collection.mock.calls.flat()).toEqual(['payment_orders', 'payment_refunds']);
  });

  it('rejects unauthorized scopes, inaccessible records and ambiguous or malformed identifiers', async () => {
    const { controller, collection } = setup();
    await expect(controller.acceptanceOrder(base.outTradeNo, {}, { ...admin, adminUser: { role: 'operator' } } as unknown as Request)).rejects.toMatchObject({ status: 403 });
    await expect(controller.acceptanceOrder(base.outTradeNo, { scenicAreaId: 'all' }, { ...admin, scenicScope: 'other' } as Request)).rejects.toMatchObject({ status: 403 });
    await expect(controller.acceptanceOrder('invalid order', {}, admin)).rejects.toMatchObject({ status: 400 });
    expect(collection).not.toHaveBeenCalled();
    await expect(controller.acceptanceOrder(base.outTradeNo, {}, { ...admin, scenicScope: 'other' } as Request)).rejects.toMatchObject({ status: 404 });
    await expect(setup([base, base]).controller.acceptanceOrder(base.outTradeNo, {}, admin)).rejects.toMatchObject({ status: 503 });
  });
});
