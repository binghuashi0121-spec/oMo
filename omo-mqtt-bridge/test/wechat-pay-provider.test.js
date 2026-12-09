const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createWechatPayProvider } = require('../wechatPayProvider');

function fixture(t, fetchResponse) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omo-pay-crypto-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const merchant = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const wechat = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const apiKey = crypto.randomBytes(16).toString('hex');
  fs.writeFileSync(path.join(dir,'private.pem'), merchant.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  fs.writeFileSync(path.join(dir,'public.pem'), wechat.publicKey.export({ type: 'spki', format: 'pem' }));
  fs.writeFileSync(path.join(dir,'api-key'), apiKey, { mode: 0o600 });
  const time = Date.parse('2026-10-15T00:00:00Z');
  const env = { WECHAT_PAY_ENABLED: 'true', WECHAT_APP_ID: 'wx6443442c17eb3220', WECHAT_PAY_MCH_ID: '1234567890', WECHAT_PAY_MERCHANT_SERIAL: 'ABCD1234', WECHAT_PAY_PUBLIC_KEY_ID: 'PUB_KEY_ID_123456',
    WECHAT_PAY_PRIVATE_KEY_PATH: path.join(dir,'private.pem'), WECHAT_PAY_PUBLIC_KEY_PATH: path.join(dir,'public.pem'), WECHAT_PAY_API_V3_KEY_PATH: path.join(dir,'api-key'),
    WECHAT_PAY_NOTIFY_URL: 'https://pay.example.com/payment/notify/payment', WECHAT_PAY_REFUND_NOTIFY_URL: 'https://pay.example.com/payment/notify/refund' };
  const signed = (body, ts=String(time/1000)) => ({ 'wechatpay-timestamp': ts, 'wechatpay-nonce': 'random-nonce', 'wechatpay-serial': env.WECHAT_PAY_PUBLIC_KEY_ID,
    'wechatpay-signature': crypto.sign('RSA-SHA256', Buffer.from(`${ts}\nrandom-nonce\n${body}\n`), wechat.privateKey).toString('base64') });
  const calls = [];
  const provider = createWechatPayProvider({ env, now: () => time, fetchImpl: async (url, options) => {
    calls.push({url,options});
    const response = fetchResponse ? fetchResponse(url,options) : { prepay_id:'wx_prepay_test' };
    if (response instanceof Response) return response;
    const body = typeof response === 'string' ? response : JSON.stringify(response);
    return { ok: true, status: 200, headers: new Headers(signed(body)), async text() { return body; } };
  } });
  function encrypted(resource) {
    const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(apiKey), '123456789012');
    cipher.setAAD(Buffer.from('transaction'));
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(resource)),cipher.final(),cipher.getAuthTag()]).toString('base64');
    const rawBody = Buffer.from(JSON.stringify({ id:'event-1',event_type:'TRANSACTION.SUCCESS',resource:{ algorithm:'AEAD_AES_256_GCM',nonce:'123456789012',associated_data:'transaction',ciphertext } }));
    return { headers:signed(rawBody.toString()),rawBody };
  }
  return { provider, env, merchant, wechat, calls, signed, encrypted, time };
}
test('provider defaults off and refuses invalid permissions/configuration', t => {
  assert.equal(createWechatPayProvider({env:{}}).enabled,false);
  const f=fixture(t);fs.chmodSync(f.env.WECHAT_PAY_PRIVATE_KEY_PATH,0o644);
  assert.throws(()=>createWechatPayProvider({env:f.env}),/owner-readable/);
  assert.throws(()=>createWechatPayProvider({env:{WECHAT_PAY_ENABLED:'true'}}),/Missing/);
});
test('actual request and mini-program signatures verify with independent crypto', async t => {
  const f=fixture(t);
  await f.provider.createJsapi({outTradeNo:'Ptest',amountFen:20000,openid:'wechat-openid',description:'oMo deposit',expiresAt:f.time+600000});
  const {url,options}=f.calls[0];assert.equal(url,'https://api.mch.weixin.qq.com/v3/pay/transactions/jsapi');assert.equal(options.redirect,'error');
  const auth=Object.fromEntries([...options.headers.Authorization.matchAll(/(\w+)="([^"]+)"/g)].map(m=>[m[1],m[2]]));
  const message=`POST\n/v3/pay/transactions/jsapi\n${auth.timestamp}\n${auth.nonce_str}\n${options.body}\n`;
  assert.equal(crypto.verify('RSA-SHA256',Buffer.from(message),f.merchant.publicKey,Buffer.from(auth.signature,'base64')),true);
  const body=JSON.parse(options.body);assert.equal(body.amount.total,20000);assert.equal(body.payer.openid,'wechat-openid');
  const client=f.provider.buildClientPayment('wx_prepay_test');
  assert.equal(crypto.verify('RSA-SHA256',Buffer.from(`${f.env.WECHAT_APP_ID}\n${client.timeStamp}\n${client.nonceStr}\n${client.package}\n`),f.merchant.publicKey,Buffer.from(client.paySign,'base64')),true);
});
test('signed and encrypted notification is accepted; tampering/expired/unknown/probe is rejected', t => {
  const f=fixture(t), notification=f.encrypted({trade_state:'SUCCESS',amount:{total:20000}});
  assert.equal(f.provider.verifyNotification(notification).resource.amount.total,20000);
  assert.throws(()=>f.provider.verifyNotification({...notification,rawBody:Buffer.from(notification.rawBody.toString().replace('event-1','event-2'))}),/SIGNATURE/);
  assert.throws(()=>f.provider.verifyNotification({...notification,headers:{...notification.headers,'wechatpay-timestamp':String(f.time/1000-301)}}),/SIGNATURE/);
  assert.throws(()=>f.provider.verifyNotification({...notification,headers:{...notification.headers,'wechatpay-serial':'PUB_KEY_ID_other'}}),/SIGNATURE/);
  assert.throws(()=>f.provider.verifyNotification({...notification,headers:{...notification.headers,'wechatpay-signature':'WECHATPAY/SIGNTEST/fake'}}),/SIGNATURE/);
  assert.throws(()=>f.provider.verifyNotification({...notification,rawBody:notification.rawBody.toString()}),/Raw/);
});
test('valid RSA signature cannot bypass AES GCM authentication', t => {
  const f=fixture(t), notification=f.encrypted({trade_state:'SUCCESS'});
  const parsed=JSON.parse(notification.rawBody);const bytes=Buffer.from(parsed.resource.ciphertext,'base64');bytes[0]^=1;parsed.resource.ciphertext=bytes.toString('base64');
  const rawBody=Buffer.from(JSON.stringify(parsed));assert.throws(()=>f.provider.verifyNotification({headers:f.signed(rawBody.toString()),rawBody}));
});
test('reject fractional money/over-refunds and serialize same refund number on retries', async t => {
  const f=fixture(t);
  assert.throws(()=>f.provider.createJsapi({outTradeNo:'p',amountFen:1.2,expiresAt:f.time+600000}),/integer fen/);
  assert.throws(()=>f.provider.requestRefund({outRefundNo:'r',outTradeNo:'p',amountFen:20100,totalFen:20000}),/exceeds/);
  const request={outRefundNo:'Rtest',outTradeNo:'Ptest',amountFen:18000,totalFen:20000,reason:'return deposit'};
  await f.provider.requestRefund(request);await f.provider.requestRefund(request);
  assert.equal(JSON.parse(f.calls[0].options.body).out_refund_no,JSON.parse(f.calls[1].options.body).out_refund_no);
  assert.equal(JSON.parse(f.calls[0].options.body).amount.currency,'CNY');
});

test('bill download validates signed metadata, fixed host and file digest', async t => {
  const bytes=Buffer.from('synthetic bill,not live money\n');
  const f=fixture(t,(url)=>url.includes('/billdownload/')?new Response(bytes):{download_url:'https://api.mch.weixin.qq.com/v3/billdownload/file?token=synthetic',hash_type:'SHA1',hash_value:crypto.createHash('sha1').update(bytes).digest('hex')});
  const result=await f.provider.downloadTradeBill('2026-10-15');assert.deepEqual(result.bytes,bytes);assert.equal(result.hashType,'SHA1');
});
test('signed bill metadata cannot redirect private authorization to another host', async t => {
  const f=fixture(t,()=>({download_url:'https://example.com/v3/billdownload/file?token=synthetic',hash_type:'SHA1',hash_value:'0'.repeat(40)}));
  await assert.rejects(f.provider.downloadTradeBill('2026-10-15'),/metadata/);assert.equal(f.calls.length,1);
});
test('fund statement download checks the account type and uses the same signed download', async t => {
  const bytes = Buffer.from('synthetic fund statement\n');
  const downloadUrl = 'https://api.mch.weixin.qq.com/v3/bill/downloadurl?token=synthetic';
  const f = fixture(t, url => url === downloadUrl ? new Response(bytes) : {
    download_url: downloadUrl,
    hash_type: 'SHA1', hash_value: crypto.createHash('sha1').update(bytes).digest('hex')
  });
  await assert.rejects(f.provider.downloadFundflowBill('2026-10-15', 'unknown'), /account type/);
  assert.equal(f.calls.length, 0);
  const result = await f.provider.downloadFundflowBill('2026-10-15', 'BASIC');
  assert.equal(f.calls[0].url, 'https://api.mch.weixin.qq.com/v3/bill/fundflowbill?bill_date=2026-10-15&account_type=BASIC');
  assert.equal(f.calls[1].url, downloadUrl);
  assert.ok(f.calls.every(call => call.options.method === 'GET'));
  assert.deepEqual(result.bytes, bytes);
});
