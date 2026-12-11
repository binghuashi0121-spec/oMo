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
describe('acceptance cash is real money but not rental receipts', () => {
  it('shows zero paid for a cancelled cashier and never treats a trade query as a signed notification', () => {
    const verified = { ...payment, amountFen: 100, payerAmountFen: 100, openid: 'fixture-private-openid' };
    const receipts = { paymentNotifiedAt: new Date('2026-12-11T00:01:00Z'), paymentNotificationId: 'evt' };
    const project = (row: CashPayment) => summarizeCash([row], []).records[0];
    expect(project({ ...verified, status: 'closed', devicePurpose: 'cancel' })).toMatchObject({
      devicePurpose: 'cancel', payerAmountFen: 0, refundedFen: 0, paymentNotification: null,
    });
    expect(project(verified)).toMatchObject({ payerAmountFen: 100, paymentNotification: null });
    expect(project({ ...verified, ...receipts, paymentNotificationTransactionId: 'other' }).paymentNotification).toBeNull();
    expect(project({ ...verified, ...receipts, paymentNotificationTransactionId: 'wx' }).paymentNotification).toEqual({
      id: 'evt', at: receipts.paymentNotifiedAt.toISOString(),
    });
    expect(JSON.stringify(project(verified))).not.toContain(verified.openid);
    expect(project(payment).payerAmountFen).toBeNull();
  });

  it('keeps refund success, signed refund notification and payer receipt independent', () => {
    const receiptDate = new Date('2026-12-11T00:05:00Z');
    const pending = summarizeCash([payment], [refund]).records[0];
    expect(pending.refundedFen).toBe(18000);
    expect(pending.refunds[0].refundNotification).toBeNull();
    expect(pending.receiptConfirmedAt).toBeNull();
    const verified = summarizeCash([{ ...payment, receiptConfirmedAt: receiptDate }], [
      { ...refund, refundNotificationId: 'refund-event', refundNotifiedAt: receiptDate },
      { ...refund, scenicAreaId: 'other-area', outRefundNo: 'unrelated' },
    ]).records[0];
    expect(verified.receiptConfirmedAt).toBe(receiptDate.toISOString());
    expect(verified.refunds).toHaveLength(1);
    expect(verified.refunds[0].refundNotification).toEqual({ id: 'refund-event', at: receiptDate.toISOString() });
  });
  it('accounts for two one-yuan payments and full refunds independently of the rental deposit', () => {
    const payments = ['one', 'two'].map(id => ({ ...payment, _id: id, kind: 'payment_acceptance',
      amountFen: 100, transactionId: `wx-${id}`, outTradeNo: id, campaignId: 'small-acceptance' }));
    const refunds = payments.map(p => ({ ...refund, _id: `r-${p._id}`, paymentId: p._id, amountFen: 100,
      outRefundNo: `r-${p._id}`, refundId: `wxr-${p._id}` }));
    const result = summarizeCash(payments, refunds);
    expect(result.acceptanceReceivedFen).toBe(200);
    expect(result.acceptanceRefundedFen).toBe(200);
    expect(result.netReceivedFen).toBe(0);
    expect(result.rentalReceivedFen).toBe(0);
    expect(result.issueCount).toBe(0);
    expect(result.acceptancePaymentCount).toBe(2);
  });
  it('keeps acceptance totals and purpose separate and retains refund trace', () => {
    const acceptance = { ...payment, _id: 'a', kind: 'payment_acceptance', transactionId: 'wxa', campaignId: 'campaign', receiptConfirmedAt: '2026-10-20T00:00:00Z' };
    const result = summarizeCash([payment, acceptance], [{ ...refund, paymentId: 'a', amountFen: 20000 }]);
    expect(result.receivedFen).toBe(40000); expect(result.acceptanceReceivedFen).toBe(20000);
    expect(result.acceptanceRefundedFen).toBe(20000); expect(result.rentalReceivedFen).toBe(20000);
    expect(result.acceptancePaymentCount).toBe(1); expect(result.records.find(p=>p.paymentId==='a')?.kind).toBe('payment_acceptance');
    expect(result.records.find(p=>p.paymentId==='a')?.refunds[0].wechatRefundId).toBe('wxr');
  });
});
