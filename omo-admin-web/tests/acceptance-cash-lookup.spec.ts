import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AcceptanceCashLookup from '../src/components/AcceptanceCashLookup.vue';
import type { CashOrderRecord } from '../src/types/domain';

const { lookup } = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock('@/api', () => ({ api: { acceptanceCashOrder: lookup } }));

const paid: CashOrderRecord = {
  paymentId: 'payment', kind: 'payment_acceptance', devicePurpose: 'pay', outTradeNo: 'ACCEPT-1',
  status: 'success', tripId: '', transactionId: 'transaction', amountFen: 100, payerAmountFen: 100,
  refundedFen: 0, refundStatus: '', paymentNotification: null, refunds: [],
};
const event = { id: 'notify-pay', at: '2026-12-11T00:10:00Z' };
let wrapper: VueWrapper;
const render = () => (wrapper = mount(AcceptanceCashLookup, {
  props: { scenicAreaId: 'all' }, global: { plugins: [ElementPlus] },
}));
async function submit() {
  await wrapper.get('form').trigger('submit');
  await flushPromises();
}
afterEach(() => { wrapper?.unmount(); lookup.mockReset(); });

describe('finance acceptance order lookup', () => {
  it('displays payer amount separately from order value and no refund receipt for an unpaid order', async () => {
    lookup.mockResolvedValue({ ...paid, status: 'closed', devicePurpose: 'cancel', payerAmountFen: 0, transactionId: '' });
    render();
    await wrapper.get('input').setValue(' ACCEPT-1 ');
    await submit();
    expect(lookup).toHaveBeenCalledWith('ACCEPT-1', 'all');
    expect(wrapper.text()).toContain('付款人实付¥0.00');
    expect(wrapper.text()).toContain('订单金额¥1.00');
    expect(wrapper.text()).not.toContain('待付款人确认到账');
  });
  it('shows transaction query, signed notification and payer refund receipt as separate milestones on refresh', async () => {
    const returned = { ...paid, paymentNotification: event, refundedFen: 100, refunds: [
      { refundNo: 'refund-1', wechatRefundId: 'wx-refund', amountFen: 100, status: 'success', refundNotification: null },
    ] };
    lookup.mockResolvedValueOnce(paid).mockResolvedValueOnce(returned).mockResolvedValueOnce({ ...returned, receiptConfirmedAt: event.at });
    render();
    await wrapper.get('input').setValue('ACCEPT-1');
    await submit();
    expect(wrapper.text()).toContain('微信支付成功通知尚无已验签通知');
    await submit();
    expect(wrapper.text()).toContain('已验签并入库');
    expect(wrapper.text()).toContain('notify-pay');
    expect(wrapper.text()).toContain('已退款¥1.00');
    expect(wrapper.text()).toContain('待付款人确认到账');
    await submit();
    expect(wrapper.text()).toContain('付款人已确认');
    expect(lookup).toHaveBeenCalledTimes(3);
  });
  it('drops late evidence when scenic scope changes and clears the previous record on lookup failure', async () => {
    let resolve!: (value: CashOrderRecord) => void;
    lookup.mockImplementationOnce(() => new Promise<CashOrderRecord>(done => { resolve = done; }));
    render();
    await wrapper.get('input').setValue('ACCEPT-1');
    await submit();
    await wrapper.setProps({ scenicAreaId: 'other' });
    resolve(paid);
    await flushPromises();
    expect(wrapper.find('dl').exists()).toBe(false);
    lookup.mockResolvedValueOnce(paid).mockRejectedValueOnce(new Error('读取失败'));
    await submit();
    expect(wrapper.find('dl').exists()).toBe(true);
    await submit();
    expect(wrapper.find('dl').exists()).toBe(false);
    expect(wrapper.get('[role="alert"]').text()).toBe('读取失败');
  });
});
