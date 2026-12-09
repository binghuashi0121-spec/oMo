const cloud = require('wx-server-sdk');
const { runPhaseOneSimulation } = require('./simulation');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

exports.main = async event => {
  try {
    return await runPhaseOneSimulation({
      db: cloud.database(), context: cloud.getWXContext(), event, env: process.env,
    });
  } catch {
    return { code: 503, msg: '模拟订单服务暂不可用' };
  }
};
