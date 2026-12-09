const crypto = require('node:crypto');
const fs = require('node:fs');

// Ordinary/direct merchants, API v3 public-key mode. No test or unsigned fallback.
function createWechatPayProvider({ env = process.env, fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  if (env.WECHAT_PAY_ENABLED !== 'true') return { enabled: false };
  const required = name => { if (!env[name]) throw new Error(`Missing ${name}`); return String(env[name]); };
  const appId = required('WECHAT_APP_ID');
  const mchId = required('WECHAT_PAY_MCH_ID');
  const serial = required('WECHAT_PAY_MERCHANT_SERIAL');
  const publicKeyId = required('WECHAT_PAY_PUBLIC_KEY_ID');
  if (!/^wx[a-zA-Z0-9]{16}$/.test(appId) || !/^\d{6,20}$/.test(mchId) || !/^[A-Fa-f0-9]+$/.test(serial) || !/^PUB_KEY_ID_\d+$/.test(publicKeyId)) throw new Error('Invalid WeChat Pay identifiers');
  const readSecret = name => {
    const filename = required(name);
    if (!filename.startsWith('/')) throw new Error(`${name} must be an absolute secret mount path`);
    if ((fs.statSync(filename).mode & 0o077) !== 0) throw new Error(`${name} must be owner-readable only (0600)`);
    return fs.readFileSync(filename, 'utf8').trim();
  };
  const privateKey = crypto.createPrivateKey(readSecret('WECHAT_PAY_PRIVATE_KEY_PATH'));
  const publicKey = crypto.createPublicKey(fs.readFileSync(required('WECHAT_PAY_PUBLIC_KEY_PATH')));
  if (privateKey.asymmetricKeyType !== 'rsa' || publicKey.asymmetricKeyType !== 'rsa' || privateKey.asymmetricKeyDetails.modulusLength < 2048 || publicKey.asymmetricKeyDetails.modulusLength < 2048) throw new Error('RSA keys must be at least 2048 bits');
  const apiKey = Buffer.from(readSecret('WECHAT_PAY_API_V3_KEY_PATH'));
  if (apiKey.length !== 32) throw new Error('API v3 key must be 32 bytes');
  const url = name => {
    const value = new URL(required(name));
    if (value.protocol !== 'https:' || value.search || value.hash || value.username || value.password) throw new Error(`Invalid ${name}`);
    return value.href;
  };
  const notifyUrl = url('WECHAT_PAY_NOTIFY_URL');
  const refundNotifyUrl = url('WECHAT_PAY_REFUND_NOTIFY_URL');
  const sign = text => crypto.sign('RSA-SHA256', Buffer.from(text), privateKey).toString('base64');
  const nonce = () => crypto.randomBytes(16).toString('hex');
  const timestamp = () => String(Math.floor(now() / 1000));
  const identifier = value => {
    if (!/^[a-zA-Z0-9_-]{1,32}$/.test(value || '')) throw new Error('Invalid merchant order identifier');
    return value;
  };
  const fen = value => { if (!Number.isSafeInteger(value) || value <= 0) throw new Error('Amount must be positive integer fen'); return value; };
  function verify(headers, rawBody) {
    const get = name => String(typeof headers.get === 'function' ? headers.get(name) || '' : headers[name] || '');
    const time = get('wechatpay-timestamp'), random = get('wechatpay-nonce'), signature = get('wechatpay-signature');
    if (get('wechatpay-serial') !== publicKeyId || !/^\d{10}$/.test(time) || Math.abs(now() / 1000 - Number(time)) > 300 || !random || signature.startsWith('WECHATPAY/SIGNTEST/') || !crypto.verify('RSA-SHA256', Buffer.from(`${time}\n${random}\n${rawBody}\n`), publicKey, Buffer.from(signature, 'base64'))) throw new Error('WECHAT_PAY_INVALID_SIGNATURE');
  }
  function authorization(method, path, body = '') {
    const time = timestamp(), random = nonce();
    const signature = sign(`${method}\n${path}\n${time}\n${random}\n${body}\n`);
    return `WECHATPAY2-SHA256-RSA2048 mchid="${mchId}",nonce_str="${random}",timestamp="${time}",serial_no="${serial}",signature="${signature}"`;
  }
  async function request(method, path, data) {
    const body = data ? JSON.stringify(data) : '';
    const response = await fetchImpl(`https://api.mch.weixin.qq.com${path}`, {
      method, redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'omo-pay/1.0', 'Wechatpay-Serial': publicKeyId,
        Authorization: authorization(method, path, body) },
      ...(body ? { body } : {})
    });
    const raw = await response.text();
    console.info('[WECHAT_PAY] API response', { requestId: response.headers.get('request-id') || '', status: response.status });
    verify(response.headers, raw);
    const parsed = raw ? JSON.parse(raw) : {};
    if (!response.ok) { const error = new Error('WeChat Pay request rejected'); error.code = parsed.code || 'WECHAT_PAY_ERROR'; error.requestId = response.headers.get('request-id'); error.status = response.status; throw error; }
    return parsed;
  }
  function validateBillDate(billDate) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(billDate)) throw new Error('Invalid bill date');
  }
  function tradeBillPath(billDate) {
    validateBillDate(billDate);
    return `/v3/bill/tradebill?bill_date=${billDate}&bill_type=ALL`;
  }
  async function downloadBill(billDate, requestPath) {
    const metadata = await request('GET', requestPath);
    const download = new URL(metadata.download_url);
    const downloadPaths = ['/v3/billdownload/file', '/v3/bill/downloadurl'];
    if (download.origin !== 'https://api.mch.weixin.qq.com' || !downloadPaths.includes(download.pathname) ||
        download.username || download.password || download.hash || !download.searchParams.get('token') ||
        [...download.searchParams.keys()].length !== 1 || metadata.hash_type !== 'SHA1' ||
        !/^[a-fA-F0-9]{40}$/.test(metadata.hash_value)) throw new Error('Invalid signed bill metadata');
    const path = download.pathname + download.search;
    const response = await fetchImpl(download.href, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { Authorization: authorization('GET', path), 'Wechatpay-Serial': publicKeyId } });
    if (!response.ok) throw new Error('Bill download failed');
    // Bill downloads have no response signature. Verify against the signed API metadata instead.
    const reader = response.body.getReader(), chunks = []; let length = 0;
    try {
      while (true) { const { value, done } = await reader.read(); if (done) break; length += value.length; if (length > 32 * 1024 * 1024) throw new Error('Bill too large'); chunks.push(Buffer.from(value)); }
    } catch (err) { await reader.cancel(); throw err; }
    const bytes = Buffer.concat(chunks);
    if (crypto.createHash('sha1').update(bytes).digest('hex') !== metadata.hash_value.toLowerCase()) throw new Error('Bill digest mismatch');
    return { billDate, hashType: 'SHA1', hashValue: metadata.hash_value.toLowerCase(), bytes };
  }
  return {
    enabled: true, appId, mchId,
    createJsapi: ({ outTradeNo, amountFen, openid, description, expiresAt }) => request('POST', '/v3/pay/transactions/jsapi', {
      appid: appId, mchid: mchId, out_trade_no: identifier(outTradeNo), description,
      time_expire: new Date(expiresAt).toISOString(), notify_url: notifyUrl,
      amount: { total: fen(amountFen), currency: 'CNY' }, payer: { openid }
    }),
    queryPayment: outTradeNo => request('GET', `/v3/pay/transactions/out-trade-no/${identifier(outTradeNo)}?mchid=${mchId}`),
    closePayment: outTradeNo => request('POST', `/v3/pay/transactions/out-trade-no/${identifier(outTradeNo)}/close`, { mchid: mchId }),
    requestRefund: ({ outRefundNo, outTradeNo, amountFen, totalFen, reason }) => {
      if (fen(amountFen) > fen(totalFen)) throw new Error('Refund exceeds payment');
      return request('POST', '/v3/refund/domestic/refunds', { out_refund_no: identifier(outRefundNo), out_trade_no: identifier(outTradeNo), reason,
        notify_url: refundNotifyUrl, amount: { refund: amountFen, total: totalFen, currency: 'CNY' } });
    },
    queryRefund: outRefundNo => request('GET', `/v3/refund/domestic/refunds/${identifier(outRefundNo)}`),
    applyTradeBill: billDate => request('GET', tradeBillPath(billDate)),
    async downloadTradeBill(billDate) {
      return downloadBill(billDate, tradeBillPath(billDate));
    },
    async downloadFundflowBill(billDate, accountType) {
      validateBillDate(billDate);
      if (!['BASIC', 'OPERATION', 'FEES'].includes(accountType)) throw new Error('Invalid fundflow account type');
      return downloadBill(billDate, `/v3/bill/fundflowbill?bill_date=${billDate}&account_type=${accountType}`);
    },
    buildClientPayment(prepayId) {
      if (!/^\w{1,128}$/.test(prepayId || '')) throw new Error('Invalid prepay ID');
      const timeStamp = timestamp(), nonceStr = nonce(), pkg = `prepay_id=${prepayId}`;
      return { timeStamp, nonceStr, package: pkg, signType: 'RSA', paySign: sign(`${appId}\n${timeStamp}\n${nonceStr}\n${pkg}\n`) };
    },
    verifyNotification({ headers, rawBody }) {
      if (!Buffer.isBuffer(rawBody)) throw new Error('Raw notification body required');
      verify(headers, rawBody.toString('utf8'));
      const notification = JSON.parse(rawBody.toString('utf8'));
      const encrypted = notification.resource;
      if (!notification.id || encrypted?.algorithm !== 'AEAD_AES_256_GCM') throw new Error('Invalid notification');
      const ciphertext = Buffer.from(encrypted.ciphertext, 'base64');
      if (ciphertext.length < 17) throw new Error('Invalid notification ciphertext');
      const decipher = crypto.createDecipheriv('aes-256-gcm', apiKey, encrypted.nonce);
      decipher.setAuthTag(ciphertext.subarray(-16));
      decipher.setAAD(Buffer.from(encrypted.associated_data || ''));
      const resource = JSON.parse(Buffer.concat([decipher.update(ciphertext.subarray(0, -16)), decipher.final()]).toString('utf8'));
      return { id: notification.id, eventType: notification.event_type, resource };
    }
  };
}

module.exports = { createWechatPayProvider };
