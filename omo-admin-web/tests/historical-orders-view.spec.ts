import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { reactive } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import HistoricalOrdersView from '../src/views/HistoricalOrdersView.vue';
import type { HistoricalOrder } from '../src/types/domain';

const state = vi.hoisted(() => ({
  app: { selectedScenicAreaId: 'live-site', dataCategory: 'business', scenicAreas: [{ id: 'live-site', name: '当前运营景区' }] },
  api: { historicalOrders: vi.fn(), historicalOrder: vi.fn() },
}));
vi.mock('@/api', () => ({ api: state.api }));
vi.mock('@/stores/app', () => ({ useAppStore: () => reactive(state.app) }));

const first: HistoricalOrder = { id: 'a', orderNo: 'ARCHIVE-A', scenicAreaId: 'archived-site', scenicAreaName: '历史景区', status: 'completed', endAt: '2026-08-08T16:00:00.000Z', refundedAmountCents: 0, currency: 'CNY' };
const second: HistoricalOrder = { id: 'b', orderNo: 'ARCHIVE-B', scenicAreaId: 'other-site', status: 'cancelled' };
let wrapper: VueWrapper;

beforeEach(() => {
  vi.resetAllMocks();
  state.api.historicalOrders.mockResolvedValue({ items: [first, second], total: 2, page: 1, pageSize: 20 });
  state.api.historicalOrder.mockImplementation(async (id: string) => id === 'a' ? first : second);
});
afterEach(() => { wrapper?.unmount(); document.body.innerHTML = ''; });

async function renderPage() {
  wrapper = mount(HistoricalOrdersView, { attachTo: document.body, global: { plugins: [ElementPlus] } });
  await flushPromises();
}

describe('historical orders', () => {
  it('starts across all historical sites and shows unknown amounts separately from zero', async () => {
    await renderPage();
    expect(state.api.historicalOrders).toHaveBeenCalledWith({ page: 1, pageSize: 20 });
    const row = wrapper.get('.el-table__body tr:first-child');
    expect(row.text()).toContain('历史景区');
    expect(row.text()).toContain('未知');
    expect(row.text()).toContain('¥0.00');
    expect(row.text()).toContain('2026-08-09 00:00:00');
    await wrapper.get('input[aria-label="搜索历史订单"]').setValue(' ARCHIVE ');
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(state.api.historicalOrders).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: 'ARCHIVE', page: 1 }));
    expect(state.api.historicalOrders.mock.lastCall?.[0]?.scenicAreaId).toBeUndefined();
  });

  it('ignores a late detail after closing it and opening another order', async () => {
    let resolveFirst!: (value: HistoricalOrder) => void;
    state.api.historicalOrder.mockImplementationOnce(() => new Promise<HistoricalOrder>((resolve) => { resolveFirst = resolve; }));
    await renderPage();
    await wrapper.get('[aria-label="查看订单 ARCHIVE-A 详情"]').trigger('click');
    await flushPromises();
    expect(document.querySelector('.el-drawer')?.textContent).toContain('历史订单详情');
    document.querySelector<HTMLButtonElement>('.el-drawer__close-btn')?.click();
    await flushPromises();
    await wrapper.get('[aria-label="查看订单 ARCHIVE-B 详情"]').trigger('click');
    await flushPromises();
    resolveFirst(first);
    await flushPromises();
    const detail = document.querySelector('.el-drawer .drawer-title-row')?.textContent;
    expect(detail).toContain('ARCHIVE-B');
    expect(detail).not.toContain('ARCHIVE-A');
  });
});
