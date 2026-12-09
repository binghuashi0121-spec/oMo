const MINI_PROGRAM_APP_ID = 'wx6443442c17eb3220';
const OUMOU_APP_ID = 'wx5a2a75a6b09155e7';

const ENVIRONMENT_DEFINITIONS = Object.freeze({
  develop: Object.freeze({
    name: 'staging',
    cloudEnvId: 'omo-platform-staging-d5a30d0fd8f',
    containerServiceName: 'mqtt-bridge-staging',
    containerPathPrefix: '/mqtt'
  }),
  trial: Object.freeze({
    name: 'staging',
    cloudEnvId: 'omo-platform-staging-d5a30d0fd8f',
    containerServiceName: 'mqtt-bridge-staging',
    containerPathPrefix: '/mqtt'
  }),
  release: Object.freeze({
    name: 'production',
    cloudEnvId: 'omo-mqtt-prod-2g4zisao87d6ec54',
    containerServiceName: 'mqtt-bridge-v3',
    containerPathPrefix: '/mqtt'
  })
});

const OUMOU_STAGING = Object.freeze({
  name: 'staging',
  cloudEnvId: 'omo-new-staging-d8fzvpuu8a129872',
  containerServiceName: 'mqtt-bridge-staging',
  containerPathPrefix: '/mqtt'
});

const OUMOU_ENVIRONMENT_DEFINITIONS = Object.freeze({
  develop: OUMOU_STAGING,
  trial: OUMOU_STAGING,
  release: Object.freeze({ name: '鸥眸正式' })
});

function readMiniProgram(wxApi) {
  if (!wxApi || typeof wxApi.getAccountInfoSync !== 'function') {
    throw new Error('无法识别小程序版本环境');
  }
  const accountInfo = wxApi.getAccountInfoSync();
  return accountInfo?.miniProgram || {};
}

function requireLegacyApp(appId) {
  if (appId && appId !== MINI_PROGRAM_APP_ID) {
    throw new Error(`小程序 AppID 不匹配：${appId}`);
  }
}

function requireEnvVersion(envVersion) {
  if (!envVersion || !Object.prototype.hasOwnProperty.call(ENVIRONMENT_DEFINITIONS, envVersion)) {
    throw new Error(`不支持的小程序版本环境：${envVersion || 'unknown'}`);
  }
  return envVersion;
}

function detectEnvVersion(wxApi = wx) {
  const { appId, envVersion } = readMiniProgram(wxApi);
  requireLegacyApp(appId);
  return requireEnvVersion(envVersion);
}

function resolveRuntimeEnvironment(envVersion, definitions = ENVIRONMENT_DEFINITIONS) {
  const config = definitions[envVersion];
  if (!config) throw new Error(`未定义的小程序版本环境：${envVersion || 'unknown'}`);
  if (!config.cloudEnvId || !config.containerServiceName || !config.containerPathPrefix) {
    throw new Error(`${config.name || envVersion} 环境未配置，已阻止连接云服务`);
  }
  return { envVersion, ...config };
}

function detectRuntimeEnvironment(wxApi = wx) {
  const { appId, envVersion } = readMiniProgram(wxApi);
  if (appId === OUMOU_APP_ID) {
    return resolveRuntimeEnvironment(requireEnvVersion(envVersion), OUMOU_ENVIRONMENT_DEFINITIONS);
  }
  requireLegacyApp(appId);
  return resolveRuntimeEnvironment(requireEnvVersion(envVersion));
}

module.exports = { MINI_PROGRAM_APP_ID, OUMOU_APP_ID, ENVIRONMENT_DEFINITIONS, detectEnvVersion, resolveRuntimeEnvironment, detectRuntimeEnvironment };
