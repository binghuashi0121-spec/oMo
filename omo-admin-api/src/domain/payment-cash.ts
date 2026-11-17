export interface CashPayment { _id: string; kind?: string; campaignId?: string; receiptConfirmedAt?: string; provider?: string; status: string; scenicAreaId: string; amountFen: number; transactionId?: string; outTradeNo?: string; tripId?: string; refundStatus?: string }
export interface CashRefund { _id: string; paymentId: string; status: string; scenicAreaId: string; amountFen: number; outRefundNo?: string; refundId?: string; tripId?: string }
export function summarizeCash(payments: CashPayment[], refunds: CashRefund[], truncated = false) {
  const validAmount = (n: number) => Number.isSafeInteger(n) && n > 0;
  const seen = new Set<string>();
  const paid = new Map<string, CashPayment>();
  let issueCount = 0;
  for (const p of payments) {
    if (p.provider !== 'wechat' || p.status !== 'success') continue;
    if (!validAmount(p.amountFen) || !p.transactionId || seen.has(p.transactionId)) { issueCount++; continue; }
    seen.add(p.transactionId); paid.set(p._id, p);
  }
  let refundedFen = 0, pendingRefundFen = 0;
  const refundIds = new Set<string>(), refundedPerPayment = new Map<string, number>();
  for (const r of refunds) {
    const p = paid.get(r.paymentId);
    if (!p || !validAmount(r.amountFen) || p.scenicAreaId !== r.scenicAreaId || r.amountFen > p.amountFen || !r.outRefundNo || refundIds.has(r.outRefundNo)) { issueCount++; continue; }
    refundIds.add(r.outRefundNo);
    if (r.status === 'success') {
      const cumulative = (refundedPerPayment.get(r.paymentId) || 0) + r.amountFen;
      if (!r.refundId || cumulative > p.amountFen) { issueCount++; continue; }
      refundedPerPayment.set(r.paymentId, cumulative); refundedFen += r.amountFen;
    } else if (['requested', 'processing'].includes(r.status)) pendingRefundFen += r.amountFen;
    else if (['failed', 'closed'].includes(r.status)) issueCount++;
  }
  const acceptancePayments = [...paid.values()].filter(p => p.kind === 'payment_acceptance');
  const acceptanceIds = new Set(acceptancePayments.map(p => p._id));
  const acceptanceReceivedFen = acceptancePayments.reduce((sum,p) => sum + p.amountFen, 0);
  const acceptanceRefundedFen = [...refundedPerPayment.entries()].filter(([id]) => acceptanceIds.has(id)).reduce((sum,[,amount]) => sum + amount, 0);
  const receivedFen = [...paid.values()].reduce((sum,p) => sum + p.amountFen, 0);
  return { acceptanceReceivedFen, acceptanceRefundedFen, acceptancePaymentCount: acceptanceIds.size, rentalReceivedFen: [...paid.values()].filter(p => !acceptanceIds.has(p._id)).reduce((sum,p) => sum + p.amountFen,0), receivedFen, refundedFen, pendingRefundFen, netReceivedFen: receivedFen - refundedFen, issueCount, paymentCount: paid.size,
    reconciliationStatus: 'wechat_bill_not_verified' as const, truncated,
    records: payments.filter(p => p.provider === 'wechat').slice(0, 200).map(p => ({ paymentId: p._id, kind: p.kind || 'deposit', campaignId: p.campaignId || '', receiptConfirmedAt: p.receiptConfirmedAt || null, tripId: p.tripId || '', outTradeNo: p.outTradeNo || '',
      transactionId: p.transactionId || '', amountFen: p.amountFen, status: p.status, refundStatus: p.refundStatus || '',
      refunds: refunds.filter(r => r.paymentId === p._id).map(r => ({ refundNo: r.outRefundNo || '', wechatRefundId: r.refundId || '', amountFen: r.amountFen, status: r.status })) })) };
}
