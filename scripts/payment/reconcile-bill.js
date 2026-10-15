const fs = require('node:fs');
const crypto = require('node:crypto');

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
function reconcileBill({ bytes, hashValue, billDate, mchId, appId, payments, refunds }) {
  if (!Buffer.isBuffer(bytes) || !/^[a-fA-F0-9]{40}$/.test(hashValue || '') || crypto.createHash('sha1').update(bytes).digest('hex') !== hashValue.toLowerCase()) throw new Error('Bill digest mismatch');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(billDate || '') || !mchId || !appId) throw new Error('Bill scope required');
  const rows = csvRows(bytes.toString('utf8')), header = rows.shift();
  const required = ['交易时间','公众账号ID','商户号','微信订单号','商户订单号','交易状态','货币种类','订单金额','商户退款单号','微信退款单号','申请退款金额','退款状态'];
  if (required.some(name => !header?.includes(name))) throw new Error('Unsupported WeChat ALL bill schema');
  const issues = [], seenPay = new Set(), seenRefund = new Set(); let paymentCount = 0, refundCount = 0;
  const byPay = new Map(payments.filter(p => p.provider === 'wechat').map(p => [p.outTradeNo, p]));
  const byRefund = new Map(refunds.map(r => [r.outRefundNo, r]));
  for (const values of rows) {
    if (values[0] === '总交易单数') break;
    if (values.length !== header.length) throw new Error('Incomplete bill row');
    const entry = Object.fromEntries(header.map((name, i) => [name, values[i]]));
    if (entry['公众账号ID'] !== appId || entry['商户号'] !== mchId) continue; // Other apps on the merchant are out of this application's scope.
    if (!entry['交易时间'].startsWith(billDate) || entry['货币种类'] !== 'CNY') { issues.push({ type: 'bill_scope_mismatch' }); continue; }
    const number = entry['商户订单号'], p = byPay.get(number);
    if (entry['交易状态'] === 'SUCCESS') {
      paymentCount++; if (seenPay.has(number)) issues.push({ type: 'duplicate_payment', number }); seenPay.add(number);
      if (!p || p.status !== 'success' || p.transactionId !== entry['微信订单号'] || p.amountFen !== yuanToFen(entry['订单金额'])) issues.push({ type: 'payment_mismatch', number });
    } else if (entry['交易状态'] === 'REFUND') {
      refundCount++; const number = entry['商户退款单号'], r = byRefund.get(number);
      if (seenRefund.has(number)) issues.push({ type: 'duplicate_refund', number }); seenRefund.add(number);
      if (!p || !r || r.paymentId !== p._id || r.refundId !== entry['微信退款单号'] || r.amountFen !== yuanToFen(entry['申请退款金额'])) issues.push({ type: 'refund_mismatch', number });
      // A trade bill contains accepted refunds and is a historical snapshot; it cannot prove today's arrival state.
      if (entry['退款状态'] !== 'SUCCESS' || r?.status !== 'success') issues.push({ type: 'refund_final_status_requires_query', number });
    } else issues.push({ type: 'unsupported_trade_state', number });
  }
  const day = value => value ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit' }).format(new Date(value)) : '';
  for (const p of payments) if (p.provider === 'wechat' && p.status === 'success' && p.mchId === mchId && p.appId === appId && day(p.paidAt) === billDate && !seenPay.has(p.outTradeNo)) issues.push({ type: 'payment_missing_from_bill', number: p.outTradeNo });
  return { billDate, digestVerified: true, metadataSourceAuthenticity: 'caller_must_verify_signed_metadata', paymentCount, refundCount, issueCount: issues.length, issues,
    conclusion: issues.length ? 'requires_review' : 'matched_supplied_ledger', databaseModified: false };
}
if (require.main === module) {
  try {
    const [billPath, ledgerPath, metadataPath, outputPath] = process.argv.slice(2);
    if (!billPath || !ledgerPath || !metadataPath || !outputPath) throw new Error('Usage: node scripts/payment/reconcile-bill.js <ALL.csv> <ledger.json> <signed-bill-metadata.json> <report.json>');
    const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
    if (metadata.hashType !== 'SHA1') throw new Error('Unsupported bill digest');
    const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    const report = reconcileBill({ ...ledger, ...metadata, bytes: fs.readFileSync(billPath) });
    fs.writeFileSync(outputPath, JSON.stringify(report, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    console.log(JSON.stringify({ paymentCount: report.paymentCount, refundCount: report.refundCount, issueCount: report.issueCount, databaseModified: false }));
    if (report.issueCount) process.exitCode = 2;
  } catch (err) { console.error(err.message); process.exitCode = 1; }
}
module.exports = { csvRows, yuanToFen, reconcileBill };
