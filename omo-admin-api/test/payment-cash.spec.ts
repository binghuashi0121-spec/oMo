import { describe, it, expect } from 'vitest';
import { summarizeCash, type CashPayment, type CashRefund } from '../src/domain/payment-cash';
const payment: CashPayment = { _id: 'p', scenicAreaId: 'area', provider: 'wechat', status: 'success', amountFen: 20000, transactionId: 'wx', outTradeNo: 'p' };
const refund: CashRefund = { _id: 'r', scenicAreaId: 'area', paymentId: 'p', status: 'success', amountFen: 18000, outRefundNo: 'r', refundId: 'wxr' };
describe('real cash ledger', () => {
  it('never converts demo_paid into real cash; pending refunds are not settled', () => {
    const result = summarizeCash([payment,{...payment,_id:'demo',provider:'demo',status:'demo_paid'}],[{...refund,status:'processing'}]);
    expect(result.receivedFen).toBe(20000); expect(result.refundedFen).toBe(0); expect(result.pendingRefundFen).toBe(18000); expect(result.netReceivedFen).toBe(20000);
    expect(result.reconciliationStatus).toBe('wechat_bill_not_verified');
  });
  it('deduplicates transaction IDs and flags excessive or mismatched refunds', () => {
    const result = summarizeCash([payment,{...payment,_id:'duplicate'}],[refund,{...refund,_id:'r2',outRefundNo:'r2',amountFen:3000}]);
    expect(result.receivedFen).toBe(20000); expect(result.refundedFen).toBe(18000); expect(result.issueCount).toBe(2);
  });
  it('failed refund is not cash refunded and is flagged for follow up', () => {
    const result = summarizeCash([payment],[{...refund,status:'failed'}]);
    expect(result.refundedFen).toBe(0);expect(result.issueCount).toBe(1);
    expect(result.records[0].transactionId).toBe('wx');
  });
});
