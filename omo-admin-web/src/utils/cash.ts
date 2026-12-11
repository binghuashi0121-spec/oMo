import type { CashOrderRecord } from '@/types/domain';
import { shanghaiTime } from './format';

const statuses: Record<string, string> = {
  success: '成功', pending: '待付款', closed: '已关闭', requested: '申请中', processing: '处理中', failed: '失败',
};

export function cashStatus(status: string) {
  return statuses[status] || status;
}

export function refundReceiptStatus(row: CashOrderRecord) {
  if (row.kind !== 'payment_acceptance' || !(row.refundedFen > 0)) return '—';
  return row.receiptConfirmedAt ? `付款人已确认 · ${shanghaiTime(row.receiptConfirmedAt)}` : '待付款人确认到账';
}
