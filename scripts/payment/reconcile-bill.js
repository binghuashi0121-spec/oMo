const fs = require('node:fs');
const crypto = require('node:crypto');
const shanghaiDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });

function csvRows(text) {
  const rows = []; let cells = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') { if (quoted && text[i + 1] === '"') { cell += '"'; i++; } else quoted = !quoted; }
    else if (!quoted && (c === ',' || c === '\n')) { cells.push(cell.replace(/^\uFEFF|^`/g, '').trim()); cell = ''; if (c === '\n') { rows.push(cells); cells = []; } }
    else if (c !== '\r') cell += c;
  }
  if (quoted) throw new Error('Invalid CSV quoting');
  if (cell || cells.length) { cells.push(cell.replace(/^`/, '').trim()); rows.push(cells); }
  return rows.filter(row => row.some(Boolean));
}
function yuanToFen(value) {
  if (!/^\d+(?:\.\d{1,2})?$/.test(value || '')) throw new Error('Invalid bill amount');
  const [whole, fraction = ''] = value.split('.');
  const result = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(result)) throw new Error('Bill amount out of range');
  return result;
}
function billDay(value) {
  if (value == null || value === '') return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? shanghaiDate.format(date) : null;
}
function refundBillDay(refund) {
  // Use create_time from the signature-verified WeChat refund query. Local
  // queue creation and final refund success may fall on different dates.
  const time = refund?.wechatAcceptedAt;
  return typeof time === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(time)
    ? billDay(time) : null;
}
const inBillScope = (payment, mchId, appId) => payment.provider === 'wechat' && payment.mchId === mchId && payment.appId === appId;

function reconcileBill({ bytes, hashValue, billDate, mchId, appId, payments, refunds, onlyOutTradeNo }) {
  if (!Buffer.isBuffer(bytes) || !/^[a-fA-F0-9]{40}$/.test(hashValue || '') || crypto.createHash('sha1').update(bytes).digest('hex') !== hashValue.toLowerCase()) throw new Error('Bill digest mismatch');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(billDate || '') || !mchId || !appId) throw new Error('Bill scope required');
  const rows = csvRows(bytes.toString('utf8')), header = rows.shift();
  const required = ['交易时间','公众账号ID','商户号','微信订单号','商户订单号','交易状态','货币种类','订单金额','商户退款单号','微信退款单号','申请退款金额','退款状态'];
  if (required.some(name => !header?.includes(name))) throw new Error('Unsupported WeChat ALL bill schema');
  const issues = [], seenPay = new Set(), seenRefund = new Set(), requiredRefundBillDates = new Set();
  let paymentCount = 0, refundCount = 0;
  const inScope = p => inBillScope(p, mchId, appId);
  const byPay = new Map(payments.filter(inScope).map(p => [p.outTradeNo, p]));
  const byPaymentId = new Map(payments.map(p => [p._id, p]));
  const byRefund = new Map(refunds.map(r => [r.outRefundNo, r]));
  const target = onlyOutTradeNo === undefined ? null : byPay.get(onlyOutTradeNo);
  if (onlyOutTradeNo !== undefined && (!target || !target.transactionId || payments.length !== 1 ||
    refunds.some(refund => refund.paymentId !== target._id))) {
    throw new Error('Single-order reconciliation requires the matching payment and its refunds');
  }
  const refundIds = new Set(refunds.map(r => r.refundId).filter(Boolean));
  for (const values of rows) {
    if (values[0] === '总交易单数') break;
    if (values.length !== header.length) throw new Error('Incomplete bill row');
    const entry = Object.fromEntries(header.map((name, i) => [name, values[i]]));
    if (entry['公众账号ID'] !== appId || entry['商户号'] !== mchId) continue; // Other apps on the merchant are out of this application's scope.
    // Match any linked identifier so a conflicting order number is still reported.
    if (target && entry['商户订单号'] !== target.outTradeNo && entry['微信订单号'] !== target.transactionId &&
      !byRefund.has(entry['商户退款单号']) && !refundIds.has(entry['微信退款单号'])) continue;
    if (!entry['交易时间'].startsWith(billDate) || entry['货币种类'] !== 'CNY') { issues.push({ type: 'bill_scope_mismatch' }); continue; }
    const number = entry['商户订单号'], p = byPay.get(number);
    if (entry['交易状态'] === 'SUCCESS') {
      paymentCount++; if (seenPay.has(number)) issues.push({ type: 'duplicate_payment', number }); seenPay.add(number);
      if (!p || p.status !== 'success' || p.transactionId !== entry['微信订单号'] || p.amountFen !== yuanToFen(entry['订单金额'])) issues.push({ type: 'payment_mismatch', number });
      if (p && billDay(p.paidAt) !== billDate) issues.push({ type: 'payment_bill_date_mismatch', number });
    } else if (entry['交易状态'] === 'REFUND') {
      refundCount++; const number = entry['商户退款单号'], r = byRefund.get(number);
      if (seenRefund.has(number)) issues.push({ type: 'duplicate_refund', number }); seenRefund.add(number);
      if (!p || p.status !== 'success' || p.transactionId !== entry['微信订单号'] || !r || r.paymentId !== p._id ||
          !r.refundId || r.refundId !== entry['微信退款单号'] || r.amountFen !== yuanToFen(entry['申请退款金额'])) {
        issues.push({ type: 'refund_mismatch', number });
      }
      const expectedDay = refundBillDay(r);
      if (expectedDay && expectedDay !== billDate) issues.push({ type: 'refund_bill_date_mismatch', number, expectedBillDate: expectedDay });
      // A trade bill contains accepted refunds and is a historical snapshot; it cannot prove today's arrival state.
      if (entry['退款状态'] !== 'SUCCESS' || r?.status !== 'success') issues.push({ type: 'refund_final_status_requires_query', number });
    } else issues.push({ type: 'unsupported_trade_state', number });
  }
  for (const p of byPay.values()) {
    if (p.status === 'success' && billDay(p.paidAt) === billDate && !seenPay.has(p.outTradeNo)) {
      issues.push({ type: 'payment_missing_from_bill', number: p.outTradeNo });
    }
  }
  for (const refund of refunds) {
    // Local requests with no evidence of WeChat acceptance do not belong in a bill yet.
    if (!refund.refundId && !refund.wechatAcceptedAt && !['processing', 'success'].includes(refund.status)) continue;
    const payment = byPaymentId.get(refund.paymentId), number = refund.outRefundNo;
    if (!payment) { issues.push({ type: 'refund_parent_unverified', number }); continue; }
    if (!inScope(payment)) continue;
    const expectedDay = refundBillDay(refund);
    if (!expectedDay) { issues.push({ type: 'refund_bill_date_unverified', number }); continue; }
    requiredRefundBillDates.add(expectedDay);
    if (expectedDay === billDate && !seenRefund.has(number)) issues.push({ type: 'refund_missing_from_bill', number });
  }
  return { billDate, digestVerified: true, metadataSourceAuthenticity: 'caller_must_verify_signed_metadata', paymentCount, refundCount,
    requiredRefundBillDates: [...requiredRefundBillDates].sort(), issueCount: issues.length, issues,
    conclusion: issues.length ? 'requires_review' : 'matched_supplied_ledger', databaseModified: false };
}

function reconcileBills({ bills, mchId, appId, payments, refunds, onlyOutTradeNo }) {
  if (!Array.isArray(bills) || !bills.length) throw new Error('At least one signed bill is required');
  const dates = new Set();
  const reports = bills.map(({ billDate, bytes, hashValue }) => {
    if (dates.has(billDate)) throw new Error('Duplicate bill date');
    dates.add(billDate);
    return reconcileBill({ billDate, bytes, hashValue, mchId, appId, payments, refunds, onlyOutTradeNo });
  });
  const requiredBillDates = new Set(reports.flatMap(report => report.requiredRefundBillDates));
  const issues = reports.flatMap(report => report.issues.map(issue => ({ ...issue, billDate: report.billDate })));
  for (const p of payments) {
    if (!inBillScope(p, mchId, appId) || p.status !== 'success') continue;
    const date = billDay(p.paidAt);
    if (date) requiredBillDates.add(date);
    else issues.push({ type: 'payment_bill_date_unverified', number: p.outTradeNo });
  }
  for (const date of requiredBillDates) if (!dates.has(date)) issues.push({ type: 'bill_date_not_supplied', billDate: date });
  return {
    digestVerified: true, metadataSourceAuthenticity: 'caller_must_verify_signed_metadata',
    requiredBillDates: [...requiredBillDates].sort(),
    paymentCount: reports.reduce((sum, report) => sum + report.paymentCount, 0),
    refundCount: reports.reduce((sum, report) => sum + report.refundCount, 0),
    issueCount: issues.length, issues, reports,
    conclusion: issues.length ? 'requires_review' : 'matched_supplied_ledger', databaseModified: false
  };
}

if (require.main === module) {
  try {
    const [billPath, ledgerPath, metadataPath, outputPath, ...more] = process.argv.slice(2);
    if (!billPath || !ledgerPath || !metadataPath || !outputPath || more.length % 2) {
      throw new Error('Usage: node scripts/payment/reconcile-bill.js <ALL.csv> <ledger.json> <signed-bill-metadata.json> <report.json> [<ALL.csv> <signed-bill-metadata.json> ...]');
    }
    const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    const inputs = [billPath, metadataPath, ...more], bills = [];
    let { mchId, appId } = ledger;
    for (let i = 0; i < inputs.length; i += 2) {
      const metadata = JSON.parse(fs.readFileSync(inputs[i + 1], 'utf8'));
      if (metadata.hashType !== 'SHA1') throw new Error('Unsupported bill digest');
      mchId ??= metadata.mchId;
      appId ??= metadata.appId;
      if ((metadata.mchId != null && metadata.mchId !== mchId) || (metadata.appId != null && metadata.appId !== appId)) {
        throw new Error('Bill merchant or AppID mismatch');
      }
      bills.push({ bytes: fs.readFileSync(inputs[i]), billDate: metadata.billDate, hashValue: metadata.hashValue });
    }
    const report = reconcileBills({ bills, mchId, appId, payments: ledger.payments, refunds: ledger.refunds });
    fs.writeFileSync(outputPath, JSON.stringify(report, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    console.log(JSON.stringify({ paymentCount: report.paymentCount, refundCount: report.refundCount,
      requiredBillDates: report.requiredBillDates, issueCount: report.issueCount, databaseModified: false }));
    if (report.issueCount) process.exitCode = 2;
  } catch (err) { console.error(err.message); process.exitCode = 1; }
}
module.exports = { csvRows, yuanToFen, reconcileBill, reconcileBills };
