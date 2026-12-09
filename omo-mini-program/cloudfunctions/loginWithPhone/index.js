// cloudfunctions/loginWithPhone/index.js
const cloud = require('wx-server-sdk')
const { loginWithTencentCode, readPhaseOneLoginSmoke, usesTencentSms } = require('./tencentPhoneLogin');
const { loginWithWechatPhone, readWechatPhaseOne } = require('./wechatPhoneLogin');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

exports.main = async (event, context) => {
  const wxContext = cloud.getWXContext()
  const db = cloud.database();
  if (event?.action === 'wechatPhoneLogin') {
    return loginWithWechatPhone({ db, context: wxContext, code: event.code, env: process.env,
      redeemPhoneCode: code => cloud.openapi.phonenumber.getPhoneNumber({ code }) });
  }
  if (event?.action === 'wechatPhaseOneRead') {
    return readWechatPhaseOne({ db, context: wxContext, token: event.token });
  }
  if (usesTencentSms(wxContext, process.env)) {
    if (event?.action === 'phase1SmokeRead') {
      return readPhaseOneLoginSmoke({ db, context: wxContext, token: event.token });
    }
    return loginWithTencentCode({
      db, context: wxContext, phone: event?.phone, code: event?.code,
      deviceInfo: event?.deviceInfo, env: process.env
    });
  }
  const { phone, code } = event;
  const currentOpenid = String(wxContext.OPENID || '').trim();
  const _ = db.command;

  // 1. 参数校验
  if (!phone || !code) {
    return { code: 400, msg: '手机号和验证码不能为空' }
  }
  if (!currentOpenid) {
    return { code: 401, msg: '无法识别微信身份' }
  }

  try {
    // 2. 验证短信验证码
    // 查询该手机号、未过期、未使用的最新一条验证码
    const smsRes = await db.collection('SmsCode')
      .where({
        phone: phone,
        code: code,
        used: false,
        expireTime: _.gt(db.serverDate()) // 过期时间大于当前时间
      })
      .orderBy('createTime', 'desc')
      .limit(1)
      .get();

    if (smsRes.data.length === 0) {
      return { code: 401, msg: '验证码无效或已过期' };
    }

    const smsRecord = smsRes.data[0];

    // 3. 标记验证码为已使用 (防止重放攻击)
    await db.collection('SmsCode').doc(smsRecord._id).update({
      data: { used: true }
    });

    // 4. 用户查找或注册
    const usersCollection = db.collection('User');
    let userRes = await usersCollection.where({ phone: phone }).get();
    let user = null;

    if (userRes.data.length === 0) {
      // 注册新用户
      const newUser = {
        phone: phone,
        openid: currentOpenid,
        openidHistory: [],
        createTime: db.serverDate(),
        updateTime: db.serverDate(),
        nickname: '微信用户_' + phone.slice(-4),
        role: 'user', // 默认权限
        status: 'active', // 账号状态
        avatarUrl: '', // 默认头像
      };
      const addRes = await usersCollection.add({ data: newUser });
      user = { ...newUser, _id: addRes._id };
    } else {
      // 老用户登录
      user = userRes.data[0];
      // 检查账号状态
      if (user.status === 'banned') {
        return { code: 403, msg: '账号已被禁用' };
      }
      // 手机验证码是重新绑定身份的唯一依据。更换 AppID 后 OpenID 会变化，
      // 因此保留旧值用于审计，并把该手机号安全绑定到当前小程序身份。
      const openidHistory = Array.isArray(user.openidHistory) ? [...user.openidHistory] : [];
      if (user.openid && user.openid !== currentOpenid && !openidHistory.includes(user.openid)) {
        openidHistory.push(user.openid);
      }
      await usersCollection.doc(user._id).update({
        data: {
          openid: currentOpenid,
          openidHistory,
          lastLoginTime: db.serverDate(),
          updateTime: db.serverDate()
        }
      });
      user = { ...user, openid: currentOpenid, openidHistory };
    }

    // 5. 创建会话 (Session)
    // 旧 AppID 下的会话不能继续代表当前身份。
    await db.collection('Session').where({
      userId: user._id,
      openid: _.neq(currentOpenid)
    }).remove();

    // 生成自定义 Token (这里简单使用 UUID 逻辑或时间戳组合)
    const token = 'session_' + currentOpenid + '_' + Date.now() + '_' + Math.random().toString(36).substr(2);
    // 30天过期
    
    await db.collection('Session').add({
      data: {
        token: token,
        userId: user._id,
        openid: currentOpenid,
        createTime: db.serverDate(),
        expireTime: db.serverDate({ offset: 30 * 24 * 60 * 60 * 1000 }),
        deviceInfo: event.deviceInfo || {}
      }
    });

    // 6. 返回结果
    return {
      code: 0,
      msg: '登录成功',
      data: {
        token: token,
        userInfo: {
          _id: user._id,
          phone: user.phone,
          nickname: user.nickname,
          role: user.role,
          avatarUrl: user.avatarUrl
        }
      }
    }

  } catch (err) {
    console.error('Login Error:', err);
    return {
      code: 500,
      msg: '服务器内部错误',
      error: err
    }
  }
}
