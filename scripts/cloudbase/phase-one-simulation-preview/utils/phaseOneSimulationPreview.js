const { OUMOU_APP_ID } = require('../config/environments');
const { isOumouPreview } = require('./simulationContext');

const PHASE_ONE_SIMULATION_PAGE = '/pages/phase-one-simulation/index';

function readPhaseOneSimulationAccess(app, platform = wx) {
  try {
    const runtime = platform.getAccountInfoSync().miniProgram;
    const settings = app.globalData;
    if (runtime.appId !== OUMOU_APP_ID || runtime.envVersion !== 'develop' ||
        settings.envVersion !== 'develop' || settings.environmentReady !== true || !isOumouPreview(app)) {
      return { blocked: 'build' };
    }

    const token = platform.getStorageSync('token');
    if (settings.isLoggedIn !== true || platform.getStorageSync('isLoggedIn') !== true ||
        platform.getStorageSync('loginProvider') !== 'wechat_phone' ||
        typeof token !== 'string' || !/^session_[a-f0-9]{64}$/.test(token)) {
      return { blocked: 'login' };
    }
    if (settings.phaseOneDbVerified !== true) return { blocked: 'verification' };
    return { token, env: settings.cloudEnvId };
  } catch {
    return { blocked: 'build' };
  }
}

function canOpenPhaseOneSimulation(app) {
  return Boolean(readPhaseOneSimulationAccess(app).token);
}

module.exports = { PHASE_ONE_SIMULATION_PAGE, canOpenPhaseOneSimulation, readPhaseOneSimulationAccess };
