import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { reactive } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OrdersView from '../src/views/OrdersView.vue';
import type { Order } from '../src/types/domain';

const state = vi.hoisted(() => ({
  app: {} as any,
  poll: null as null | (() => Promise<void>),
  api: { orders: vi.fn(), order: vi.fn(), addOrderNote: vi.fn(), deleteOrderNote: vi.fn() },
  confirm: vi.fn(),
  message: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));
vi.mock('@/composables/useVisiblePolling', () => ({ useVisiblePolling: (callback: () => Promise<void>, interval: number) => { expect(interval).toBe(5_000); state.poll = callback; } }));
vi.mock('@/api', () => ({ api: state.api }));
vi.mock('@/stores/app', () => ({ useAppStore: () => state.app }));
vi.mock('element-plus', async original => ({ ...await original<typeof import('element-plus')>(), ElMessageBox: { confirm: state.confirm }, ElMessage: state.message }));

function order(id: string): Order {
  return { id, scenicAreaId: 'tianmashan', orderNo: id, userMasked: '138****0000', vehicleId: 'car', vehicleNo: 'OMO_0008', status: 'completed', createdAt: new Date().toISOString(), distanceKm: 0, durationMinutes: 1, originalAmountCents: 100, effectiveAmountCents: 100, noteCount: 1, dataCategory: 'test', categoryReason: '隔离测试', notes: [{ id: `note-${id}`, orderId: id, content: `备注${id}`, createdAt: new Date().toISOString(), createdBy: '管理员' }] };
}
let wrapper: VueWrapper;
const records = [order('A'), order('B')];

async function clickButton(text: string, index = 0) {
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).filter(button => button.textContent?.trim() === text);
  expect(buttons[index]).toBeTruthy();
  buttons[index].click();
  await flushPromises();
}
async function renderOrder() {
  wrapper = mount(OrdersView, { attachTo: document.body, global: { plugins: [ElementPlus] } });
  await flushPromises();
  await clickButton('详情');
}

beforeEach(() => {
  vi.clearAllMocks();
  state.app = reactive({ selectedScenicAreaId: 'tianmashan', dataCategory: 'all', scenicAreas: [{ id: 'tianmashan', shortName: '天马山' }] });
  state.api.orders.mockResolvedValue({ items: structuredClone(records), total: 2, page: 1, pageSize: 10 });
  state.api.order.mockImplementation(async id => structuredClone(records.find(item => item.id === id)));
  state.confirm.mockResolvedValue('confirm');
});
afterEach(() => { wrapper?.unmount(); document.body.innerHTML = ''; });

describe('order note removal', () => {
  it('returns status filters to all and resets pagination while keeping the search context', async () => {
    state.api.orders.mockResolvedValue({ items: structuredClone(records), total: 25, page: 1, pageSize: 10 });
    wrapper = mount(OrdersView, { attachTo: document.body, global: { plugins: [ElementPlus] } });
    await flushPromises();
    await wrapper.get('input[placeholder="订单号 / 车辆 / 手机"]').setValue('OMO');
    await clickButton('查询');
    for (const label of ['待取车', '进行中', '已完成', '已取消', '全部状态']) {
      await wrapper.get('.btn-next').trigger('click');
      await flushPromises();
      expect(state.api.orders.mock.calls.at(-1)![0].page).toBe(2);
      await wrapper.get('.el-select__wrapper').trigger('click');
      await flushPromises();
      const option = Array.from(document.querySelectorAll<HTMLElement>('.el-select-dropdown__item')).find(item => item.textContent?.trim() === label)!;
      option.click();
      await flushPromises();
      expect(state.api.orders.mock.calls.at(-1)![0]).toMatchObject({ page: 1, keyword: 'OMO', scenicAreaId: 'tianmashan', dataCategory: 'all' });
    }
    expect(state.api.orders.mock.calls.at(-1)![0].status).toBe('');
    await wrapper.get('.el-select__wrapper').trigger('click');
    await flushPromises();
    const completed = Array.from(document.querySelectorAll<HTMLElement>('.el-select-dropdown__item')).find(item => item.textContent?.trim() === '已完成')!;
    completed.click();
    await flushPromises();
    await wrapper.get('.el-select').trigger('mouseenter');
    await wrapper.get('.el-select__clear').trigger('click');
    await flushPromises();
    expect(state.api.orders.mock.calls.at(-1)![0]).toMatchObject({ status: '', page: 1, keyword: 'OMO' });
  });

  it('keeps the note when confirmation is cancelled', async () => {
    state.confirm.mockRejectedValue('cancel');
    await renderOrder();
    await clickButton('删除');
    expect(state.api.deleteOrderNote).not.toHaveBeenCalled();
    expect(document.querySelector('.notes-timeline')?.textContent).toContain('备注A');
    expect(state.message.error).not.toHaveBeenCalled();
  });

  it('updates detail and list counts while keeping the open drawer', async () => {
    state.api.deleteOrderNote.mockResolvedValue({ ...records[0], notes: [], noteCount: 0 });
    await renderOrder();
    await clickButton('删除');
    expect(state.api.deleteOrderNote).toHaveBeenCalledWith('A', 'note-A');
    expect(document.querySelector('.notes-timeline')).toBeNull();
    expect(document.querySelector('.el-drawer')?.textContent).toContain('暂无内部备注');
    expect(wrapper.findAll('.order-primary small')).toHaveLength(1);
  });

  it('preserves the note and allows retry after a network failure', async () => {
    state.api.deleteOrderNote.mockRejectedValueOnce(new Error('网络失败')).mockResolvedValueOnce({ ...records[0], notes: [], noteCount: 0 });
    await renderOrder();
    await clickButton('删除');
    expect(document.querySelector('.notes-timeline')?.textContent).toContain('备注A');
    expect(state.message.error).toHaveBeenCalledWith('网络失败');
    await clickButton('删除');
    expect(document.querySelector('.notes-timeline')).toBeNull();
  });

  it('does not replace another order when the previous deletion finishes late', async () => {
    let finish!: (value: Order) => void;
    state.api.deleteOrderNote.mockReturnValue(new Promise<Order>(resolve => { finish = resolve; }));
    await renderOrder();
    await clickButton('删除');
    const close = document.querySelector<HTMLButtonElement>('.el-drawer__close-btn')!;
    close.click();
    await flushPromises();
    await clickButton('详情', 1);
    finish({ ...records[0], notes: [], noteCount: 0 });
    await flushPromises();
    expect(document.querySelector('.notes-timeline')?.textContent).toContain('备注B');
    expect(document.querySelector('.drawer-title-row')?.textContent).toContain('B');
  });
});


describe('visible polling', () => {
  it('refreshes the open order without replacing a draft note or query', async () => {
    await renderOrder();
    const draft = wrapper.get('textarea');
    await draft.setValue('尚未提交的备注');
    state.api.order.mockResolvedValue({ ...records[0], status: 'active' });
    await state.poll!();
    await flushPromises();
    expect((draft.element as HTMLTextAreaElement).value).toBe('尚未提交的备注');
    expect(document.querySelector('.el-drawer')?.textContent).toContain('进行中');
    expect(state.api.orders).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, scenicAreaId: 'tianmashan', dataCategory: 'all' }));
  });

  it('does not let a pending detail poll replace a newly selected order', async () => {
    await renderOrder();
    let release: (value: Order) => void;
    state.api.order.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const poll = state.poll!();
    await flushPromises();
    await clickButton('详情', 1);
    release!({ ...records[0], orderNo: 'stale response' });
    await poll;
    await flushPromises();
    const drawer = document.querySelector('.el-drawer')?.textContent;
    expect(drawer).toContain('B');
    expect(drawer).not.toContain('stale response');
  });
});
