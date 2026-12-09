const { createHash, randomBytes } = require('node:crypto');

const APP_ID = 'wx5a2a75a6b09155e7';
const ENV_ID = 'omo-new-staging-d8fzvpuu8a129872';
const AUTH_SOURCE = 'wechat_phone';
const MAX_SESSION_AGE = 12 * 60 * 60 * 1000;
const SMOKE_ID = '6a4a64720000000000000001';

const hash = value => createHash('sha256').update(value).digest('hex');
const accountId = openid => hash(JSON.stringify([APP_ID, openid])).slice(0, 24);
const noSession = () => ({ code: 401, msg: '登录会话无效或已过期' });
const invalidCode = () => ({ code: 401, msg: '手机号授权已失效，请重新授权' });

function openIdFor(context) {
  if (context?.APPID !== APP_ID || context?.ENV !== ENV_ID) return '';
  return typeof context.OPENID === 'string' && /^[A-Za-z0-9_-]{6,128}$/.test(context.OPENID)
    ? context.OPENID : '';
}

async function readDoc(reference) {
  try {
    const { data } = await reference.get();
    return Array.isArray(data) ? data[0] ?? null : data ?? null;
  } catch (error) {
    if (/DATABASE_DOCUMENT_NOT_EXIST|document.*(?:not exist|not found)/i.test(
      [error.code, error.errCode, error.errMsg, error.message].join(' ')
    )) return null;
    throw error;
  }
}

async function loginWithWechatPhone({ db, context, code, env, redeemPhoneCode }) {
  const openid = openIdFor(context);
  if (!openid) return noSession();
  if (env.OMO_WECHAT_PHONE_ENABLED !== 'true') return { code: 503, msg: '微信手机号登录暂未开通' };
  if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{6,256}$/.test(code)) return invalidCode();

  let response;
  try {
    // WeChat consumes the one-time code. Do not retry or let the device supply a phone number.
    response = await redeemPhoneCode(code);
  } catch (error) {
    const code = Number(error?.errCode ?? error?.errcode);
    return [40029, 40163].includes(code) ? invalidCode() : { code: 503, msg: '微信手机号验证暂不可用' };
  }
  const providerCode = Number(response?.errCode ?? response?.errcode);
  if ([40029, 40163].includes(providerCode)) return invalidCode();
  if (providerCode !== 0) return { code: 503, msg: '微信手机号验证暂不可用' };
  const phoneInfo = response.phoneInfo ?? response.phone_info;
  const phone = phoneInfo?.purePhoneNumber ?? phoneInfo?.pure_phone_number;
  const country = phoneInfo?.countryCode ?? phoneInfo?.country_code;
  if (phoneInfo?.watermark?.appid !== APP_ID || String(country) !== '86' ||
      typeof phone !== 'string' || !/^1[3-9]\d{9}$/.test(phone)) {
    return { code: 422, msg: '微信返回的手机号信息无法核实' };
  }

  const userId = accountId(openid);
  const token = 'session_' + randomBytes(32).toString('hex');
  const now = Date.now();
  const expiresAt = now + MAX_SESSION_AGE;
  try {
    return await db.runTransaction(async tx => {
      const reference = tx.collection('User').doc(userId);
      const existing = await readDoc(reference);
      if (existing && (existing.openid !== openid || existing.appId !== APP_ID)) return noSession();
      if (existing?.status === 'banned') return { code: 403, msg: '账号已停用' };
      const nickname = existing?.nickname || '微信用户_' + phone.slice(-4);
      const profile = { phone, openid, appId: APP_ID, nickname, updateTime: new Date(now), lastLoginTime: new Date(now) };
      if (existing) await reference.update({ data: profile });
      else await reference.set({ data: { ...profile, role: 'user', status: 'active', createTime: new Date(now) } });
      await tx.collection('Session').doc(userId).set({ data: {
        userId, openid, appId: APP_ID, authSource: AUTH_SOURCE, tokenHash: hash(token),
        createTime: new Date(now), expireTime: new Date(expiresAt)
      } });
      return { code: 0, data: { token, expiresAt, userInfo: { _id: userId, nickname, role: 'user' } } };
    });
  } catch {
    return { code: 503, msg: '登录未完成，请重新授权' };
  }
}

async function readWechatPhaseOne({ db, context, token }) {
  const openid = openIdFor(context);
  if (!openid || typeof token !== 'string' || !/^session_[a-f0-9]{64}$/.test(token)) return noSession();
  try {
    const userId = accountId(openid);
    const [session, user] = await Promise.all([
      readDoc(db.collection('Session').doc(userId)),
      readDoc(db.collection('User').doc(userId))
    ]);
    if (session?.openid !== openid || session.appId !== APP_ID || session.authSource !== AUTH_SOURCE ||
        session.tokenHash !== hash(token) || !(new Date(session.expireTime).getTime() > Date.now()) ||
        user?.openid !== openid || user.appId !== APP_ID || user.status !== 'active') return noSession();
    const sample = await readDoc(db.collection('omo_phase1_smoke').doc(SMOKE_ID));
    if (sample?.purpose !== 'phase1-login-acceptance' || typeof sample.name !== 'string') {
      return { code: 404, msg: '目标库验收样本尚未准备好' };
    }
    return { code: 0, data: { purpose: sample.purpose } };
  } catch {
    return { code: 503, msg: '目标库读取暂不可用' };
  }
}

module.exports = { loginWithWechatPhone, readWechatPhaseOne };
