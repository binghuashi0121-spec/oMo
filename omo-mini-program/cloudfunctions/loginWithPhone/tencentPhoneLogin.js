const { createHash, createHmac, randomBytes, timingSafeEqual } = require('node:crypto');

const TARGET_ENV = 'omo-new-staging-d8fzvpuu8a129872';
const TARGET_APP = 'wx5a2a75a6b09155e7';
const DOMESTIC_PHONE = /^1[3-9]\d{9}$/;
const MAX_ATTEMPTS = 5;
const SESSION_TTL_MS = 30 * 24 * 60 * 60_000;

function usesTencentSms(context, env) {
  return env.SMS_VERIFICATION_MODE === 'tencent' ||
    context.ENV === TARGET_ENV || context.APPID === TARGET_APP;
}

function getTargetOpenId(context) {
  if (context.ENV !== TARGET_ENV || context.APPID !== TARGET_APP) return '';
  return typeof context.OPENID === 'string' ? context.OPENID.trim() : '';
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

function cleanDeviceInfo(input) {
  const fields = ['brand', 'model', 'platform', 'system', 'version'];
  return Object.fromEntries(fields
    .filter((key) => typeof input?.[key] === 'string')
    .map((key) => [key, input[key].slice(0, 96)]));
}

function matchesCode(challenge, hmacKey, phone, openid, code) {
  const recordedHash = Buffer.from(challenge.codeHash ?? '', 'hex');
  const candidateHash = createHmac('sha256', hmacKey)
    .update(JSON.stringify([challenge.requestId, phone, openid, code])).digest();
  return recordedHash.length === candidateHash.length && timingSafeEqual(recordedHash, candidateHash);
}

async function loginWithTencentCode({ db, context, phone, code, env, deviceInfo }) {
  const openid = getTargetOpenId(context);
  if (!openid) return { code: 401, msg: '无法识别微信身份' };
  if (typeof phone !== 'string' || !DOMESTIC_PHONE.test(phone) ||
      typeof code !== 'string' || !/^\d{6}$/.test(code)) {
    return { code: 400, msg: '手机号或验证码格式有误' };
  }
  const testPhone = env.SMS_TEST_PHONE;
  if (typeof testPhone !== 'string' || !DOMESTIC_PHONE.test(testPhone)) {
    return { code: 503, msg: '登录服务暂未就绪' };
  }
  if (phone !== testPhone) {
    return { code: 403, msg: '该手机号暂未开放验证' };
  }
  const hmacKey = env.SMS_CODE_HMAC_KEY;
  if (!hmacKey || Buffer.byteLength(hmacKey) < 32) {
    return { code: 503, msg: '登录服务暂未就绪' };
  }
  const invalid = { code: 401, msg: '验证码无效或已过期' };
  const userId = recordId('user:' + phone);
  const phoneId = recordId('phone:' + phone);
  const token = 'session_' + randomBytes(32).toString('hex');

  try {
    return await db.runTransaction(async (tx) => {
      const smsRef = tx.collection('SmsCode').doc(phoneId);
      const challenge = await readOptional(smsRef);
      const now = Date.now();
      if (challenge?.state !== 'sent' || challenge.openid !== openid ||
          !Number.isFinite(challenge.expiresAt) || challenge.expiresAt <= now ||
          !Number.isInteger(challenge.attempts) || challenge.attempts >= MAX_ATTEMPTS) {
        return invalid;
      }
      if (!matchesCode(challenge, hmacKey, phone, openid, code)) {
        await smsRef.update({ data: { attempts: challenge.attempts + 1 } });
        return invalid;
      }

      const userRef = tx.collection('User').doc(userId);
      let user = await readOptional(userRef);
      if (user && user.phone !== phone) throw new Error('Account record mismatch');
      if (user?.status === 'banned') {
        await smsRef.update({ data: { state: 'used', codeHash: '' } });
        return { code: 403, msg: '账号已被禁用' };
      }
      if (user) {
        const openidHistory = Array.isArray(user.openidHistory) ? [...user.openidHistory] : [];
        if (user.openid && user.openid !== openid && !openidHistory.includes(user.openid)) {
          openidHistory.push(user.openid);
        }
        await userRef.update({ data: {
          openid, openidHistory, lastLoginTime: new Date(now), updateTime: new Date(now)
        } });
      } else {
        user = {
          phone, openid, openidHistory: [],
          nickname: '微信用户_' + phone.slice(-4), role: 'user', status: 'active', avatarUrl: '',
          createTime: new Date(now), lastLoginTime: new Date(now), updateTime: new Date(now)
        };
        await userRef.set({ data: user });
      }
      await tx.collection('Session').doc(userId).set({ data: {
        token, userId, openid, createTime: new Date(now), expireTime: new Date(now + SESSION_TTL_MS),
        deviceInfo: cleanDeviceInfo(deviceInfo)
      } });
      await smsRef.update({ data: { state: 'used', codeHash: '' } });
      return { code: 0, msg: '登录成功', data: { token, userInfo: {
        _id: userId, phone: user.phone, nickname: user.nickname, role: user.role, avatarUrl: user.avatarUrl
      } } };
    });
  } catch {
    return { code: 500, msg: '登录暂未完成，请稍后再试' };
  }
}

async function readPhaseOneLoginSmoke({ db, context, token }) {
  const openid = getTargetOpenId(context);
  const unauthenticated = { code: 401, msg: '登录会话无效或已过期' };
  if (!openid || typeof token !== 'string' || !/^session_[a-f0-9]{64}$/.test(token)) {
    return unauthenticated;
  }
  try {
    const { data } = await db.collection('Session').where({ token, openid }).limit(1).get();
    const session = data?.[0];
    if (session?.token !== token || session.openid !== openid || !session.userId ||
        !(new Date(session.expireTime).getTime() > Date.now())) {
      return unauthenticated;
    }
    const record = await readOptional(db.collection('omo_phase1_smoke').doc('6a4a64720000000000000001'));
    if (record?.purpose !== 'phase1-login-acceptance' || typeof record.name !== 'string' || !record.name) {
      return { code: 404, msg: '新环境验收样本尚未就绪' };
    }
    return { code: 0, msg: '读取成功', data: { name: record.name, purpose: record.purpose } };
  } catch {
    return { code: 500, msg: '验收样本读取失败，请稍后再试' };
  }
}

module.exports = { loginWithTencentCode, readPhaseOneLoginSmoke, usesTencentSms };
