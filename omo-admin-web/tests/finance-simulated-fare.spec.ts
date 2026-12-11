import { flushPromises, mount } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { expect, it, vi } from 'vitest';
import FinanceView from '../src/views/FinanceView.vue';
import type { Settlement } from '../src/types/domain';

const api = vi.hoisted(() => ({ settlements: vi.fn(), settlement: vi.fn(), financeSummary: vi.fn() }));
vi.mock('@/api', () => ({ api }));
vi.mock('@/composables/useVisiblePolling', () => ({ useVisiblePolling: vi.fn() }));
vi.mock('@/stores/app', () => ({ useAppStore: () => ({ selectedScenicAreaId: 'all', dataCategory: 'test' }) }));

it('shows stored fare components and distinguishes the simulated ¥29 bill from the ¥0 payment', async () => {
  const record: Settlement = {
    id: 's1', orderId: 't1', orderNo: 'TEST-RIDE-01', scenicAreaId: 'test-scenic', dataCategory: 'test',
    originalAmountCents: 2900, effectiveAmountCents: 2900, adjustmentAmountCents: 0,
    paymentStatus: 'demo_paid', paymentProvider: 'demo', settledAt: '2026-12-11T14:00:00Z',
  };
  api.financeSummary.mockResolvedValue({ originalAmountCents: 0, adjustmentAmountCents: 0, effectiveAmountCents: 0, settlementCount: 0 });
  api.settlements.mockResolvedValue({ items: [record], total: 1 });
  api.settlement.mockResolvedValue({ ...record, fare: { timeCents: 600, distanceCents: 1500, parkingCents: 800 }, simulationPaidCents: 0 });
  const wrapper = mount(FinanceView, { attachTo: document.body, global: { plugins: [ElementPlus] } });
  try {
    await flushPromises();
    const button = wrapper.findAll('button').find(b => b.text() === '详情');
    expect(button).toBeDefined();
    await button!.trigger('click');
    await flushPromises();
    expect(api.settlement).toHaveBeenCalledWith('s1');
    const drawer = document.querySelector('.el-drawer');
    expect(drawer?.textContent).toContain(record.orderNo);
    const details = drawer?.querySelector('.detail-descriptions')?.textContent;
    expect(details).toContain('时长费¥6.00');
    expect(details).toContain('里程费¥15.00');
    expect(details).toContain('临停费¥8.00');
    expect(details).toContain('模拟行程实付¥0.00');
    expect(drawer?.querySelector('.finance-equation .result')?.textContent).toContain('¥29.00');
  } finally {
    wrapper.unmount();
    document.body.replaceChildren();
  }
});
