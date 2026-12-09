const { createHash, createHmac, randomInt, randomUUID } = require('node:crypto');

const TARGET_ENV = 'omo-new-staging-d8fzvpuu8a129872';
const TARGET_APP = 'wx5a2a75a6b09155e7';
const DOMESTIC_PHONE = /^1[3-9]\d{9}$/;
const SEND_COOLDOWN_MS = 60_000;
const CODE_TTL_MS = 5 * 60_000;

function usesTencentSms(context, env) {
  return env.SMS_VERIFICATION_MODE === 'tencent' ||
    context.ENV === TARGET_ENV || context.APPID === TARGET_APP;
}

function getConfig(env) {
  const templateId = env.TENCENT_SMS_TEMPLATE_ID;
  const sdkAppId = env.TENCENT_SMS_SDK_APP_ID;
  const signName = env.TENCENT_SMS_SIGN_NAME;
  const secretId = env.TENCENT_SMS_SECRET_ID;
  const secretKey = env.TENCENT_SMS_SECRET_KEY;
  const hmacKey = env.SMS_CODE_HMAC_KEY;
  if (!/^\d+$/.test(sdkAppId ?? '') || !/^\d+$/.test(templateId ?? '') ||
      !signName || !secretId || !secretKey || !hmacKey || Buffer.byteLength(hmacKey) < 32) {
    return null;
  }
  return { sdkAppId, templateId, signName, hmacKey, secretId, secretKey, token: env.TENCENT_SMS_SESSION_TOKEN };
}

function makeClient(config) {
  const { sms } = require('tencentcloud-sdk-nodejs-sms');
  return new sms.v20210111.Client({
    credential: { secretId: config.secretId, secretKey: config.secretKey, token: config.token },
    region: 'ap-guangzhou',
    profile: { httpProfile: { endpoint: 'sms.tencentcloudapi.com', reqTimeout: 5 } }
  });
}

function recordId(value) {
  return createHash('sha256').update(value).digest('hex').slice(0, 24);
}

async function readOptional(ref) {
  try {
    const { data } = await ref.get();
    return Array.isArray(data) ? data[0] ?? null : data ?? null;
  } catch (error) {
    if (/DATABASE_DOCUMENT_NOT_EXIST|document.*(?:not exist|not found)/i.test(
      [error.code, error.errCode, error.errMsg, error.message].join(' ')
    )) return null;
    throw error;
  }
}

async function sendTencentCode({ db, context, phone, env, clientFactory = makeClient }) {
  const openid = typeof context.OPENID === 'string' ? context.OPENID.trim() : '';
  if (!openid || context.ENV !== TARGET_ENV || context.APPID !== TARGET_APP) {
    return { code: 401, msg: '无法识别微信身份' };
  }
  if (typeof phone !== 'string' || !DOMESTIC_PHONE.test(phone)) {
    return { code: 400, msg: '请输入有效手机号' };
  }
  const testPhone = env.SMS_TEST_PHONE;
  if (typeof testPhone !== 'string' || !DOMESTIC_PHONE.test(testPhone)) {
    return { code: 503, msg: '短信服务暂未就绪' };
  }
  if (phone !== testPhone) {
    return { code: 403, msg: '该手机号暂未开放验证' };
  }
  const config = getConfig(env);
  if (!config) return { code: 503, msg: '短信服务暂未就绪' };

  const code = String(randomInt(1_000_000)).padStart(6, '0');
  const requestId = randomUUID();
  const codeHash = createHmac('sha256', config.hmacKey)
    .update(JSON.stringify([requestId, phone, openid, code])).digest('hex');
  const phoneId = recordId('phone:' + phone);
  const senderId = recordId('sender:' + openid);

  try {
    const reserved = await db.runTransaction(async (tx) => {
      const records = tx.collection('SmsCode');
      const phoneRef = records.doc(phoneId);
      const senderRef = records.doc(senderId);
      const phoneState = await readOptional(phoneRef);
      const senderState = await readOptional(senderRef);
      const now = Date.now();
      if (phoneState?.nextSendAt > now || senderState?.nextSendAt > now) return false;

      const nextSendAt = now + SEND_COOLDOWN_MS;
      await phoneRef.set({ data: {
        requestId, openid, codeHash, nextSendAt, state: 'pending', attempts: 0
      } });
      await senderRef.set({ data: { nextSendAt } });
      return true;
    });
    if (!reserved) return { code: 429, msg: '发送过于频繁，请稍后再试' };

    const recipient = '+86' + phone;
    const response = await clientFactory(config).SendSms({
      SmsSdkAppId: config.sdkAppId,
      SignName: config.signName,
      TemplateId: config.templateId,
      TemplateParamSet: [code],
      PhoneNumberSet: [recipient]
    });
    const delivery = response?.SendStatusSet;
    if (delivery?.length !== 1 || delivery[0].Code !== 'Ok' || delivery[0].PhoneNumber !== recipient) {
      return { code: 502, msg: '验证码发送失败，请稍后再试' };
    }

    const markedSent = await db.runTransaction(async (tx) => {
      const ref = tx.collection('SmsCode').doc(phoneId);
      const challenge = await readOptional(ref);
      if (challenge?.requestId !== requestId || challenge.state !== 'pending') return false;
      await ref.update({ data: { state: 'sent', expiresAt: Date.now() + CODE_TTL_MS } });
      return true;
    });
    return markedSent
      ? { code: 0, msg: '验证码发送成功' }
      : { code: 503, msg: '验证码请求已更新，请稍后再试' };
  } catch {
    return { code: 502, msg: '验证码发送失败，请稍后再试' };
  }
}

module.exports = { sendTencentCode, usesTencentSms };
