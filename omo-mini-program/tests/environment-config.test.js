const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const { runInNewContext } = require('node:vm');
const {
  MINI_PROGRAM_APP_ID,
  OUMOU_APP_ID,
  ENVIRONMENT_DEFINITIONS,
  detectEnvVersion,
  resolveRuntimeEnvironment,
  detectRuntimeEnvironment
} = require('../config/environments');

test('maps WeChat development and trial versions to staging', () => {
  assert.equal(ENVIRONMENT_DEFINITIONS.develop.name, 'staging');
  assert.equal(ENVIRONMENT_DEFINITIONS.develop.cloudEnvId, 'omo-platform-staging-d5a30d0fd8f');
  assert.equal(ENVIRONMENT_DEFINITIONS.develop.containerServiceName, 'mqtt-bridge-staging');
  assert.equal(ENVIRONMENT_DEFINITIONS.trial.name, 'staging');
  assert.equal(ENVIRONMENT_DEFINITIONS.trial.cloudEnvId, 'omo-platform-staging-d5a30d0fd8f');
  assert.equal(ENVIRONMENT_DEFINITIONS.release.name, 'production');
  assert.notEqual(ENVIRONMENT_DEFINITIONS.trial.cloudEnvId, ENVIRONMENT_DEFINITIONS.release.cloudEnvId);
  assert.notEqual(ENVIRONMENT_DEFINITIONS.trial.containerServiceName, ENVIRONMENT_DEFINITIONS.release.containerServiceName);
});

test('detects only known envVersion values', () => {
  assert.equal(detectEnvVersion({ getAccountInfoSync: () => ({ miniProgram: { appId: MINI_PROGRAM_APP_ID, envVersion: 'trial' } }) }), 'trial');
  assert.throws(() => detectEnvVersion({ getAccountInfoSync: () => ({ miniProgram: { envVersion: 'preview' } }) }), /不支持/);
  assert.throws(() => detectEnvVersion({ getAccountInfoSync: () => ({ miniProgram: { appId: 'wx840d0cae0a1be322', envVersion: 'trial' } }) }), /AppID 不匹配/);
});

test('resolves configured environments without falling back to production', () => {
  assert.equal(resolveRuntimeEnvironment('develop').cloudEnvId, 'omo-platform-staging-d5a30d0fd8f');
  assert.equal(resolveRuntimeEnvironment('trial').cloudEnvId, 'omo-platform-staging-d5a30d0fd8f');
  assert.equal(resolveRuntimeEnvironment('release').cloudEnvId, 'omo-mqtt-prod-2g4zisao87d6ec54');
});

test('resolves an explicitly configured staging environment', () => {
  const definitions = { trial: { name: 'staging', cloudEnvId: 'omo-platform-staging-123', containerServiceName: 'mqtt-bridge-staging', containerPathPrefix: '/mqtt' } };
  assert.deepEqual(resolveRuntimeEnvironment('trial', definitions), { envVersion: 'trial', ...definitions.trial });
});

const wxAccount = (appId, envVersion) => ({ getAccountInfoSync: () => ({ miniProgram: { appId, envVersion } }) });

test('new AppID development and trial stay in the company target environment', () => {
  for (const envVersion of ['develop', 'trial']) {
    const runtime = detectRuntimeEnvironment(wxAccount(OUMOU_APP_ID, envVersion));
    assert.equal(runtime.envVersion, envVersion);
    assert.equal(runtime.cloudEnvId, 'omo-new-staging-d8fzvpuu8a129872');
    assert.notEqual(runtime.cloudEnvId, resolveRuntimeEnvironment(envVersion).cloudEnvId);
  }
});

test('new AppID release and unknown AppIDs do not resolve a cloud environment', () => {
  assert.throws(() => detectRuntimeEnvironment(wxAccount(OUMOU_APP_ID, 'release')), /鸥眸正式\s*环境未配置/);
  assert.throws(() => detectRuntimeEnvironment(wxAccount('wx840d0cae0a1be322', 'trial')), /AppID 不匹配/);
  assert.throws(() => detectRuntimeEnvironment(wxAccount(OUMOU_APP_ID, 'preview')), /不支持/);
});

test('runtime and legacy helpers preserve all legacy mappings and missing-AppID behavior', () => {
  for (const envVersion of ['develop', 'trial', 'release']) {
    const legacy = wxAccount(MINI_PROGRAM_APP_ID, envVersion);
    const missing = wxAccount(undefined, envVersion);
    assert.deepEqual(detectRuntimeEnvironment(legacy), resolveRuntimeEnvironment(envVersion));
    assert.deepEqual(detectRuntimeEnvironment(missing), resolveRuntimeEnvironment(envVersion));
    assert.equal(detectEnvVersion(missing), envVersion);
  }
});

test('app launch initializes the exact new cloud environment and stops before init on release', () => {
  const sourceFile = require.resolve('../app');
  const source = readFileSync(sourceFile, 'utf8');
  const initialized = [];
  const launch = (envVersion) => {
    let app;
    runInNewContext(source, {
      require: createRequire(sourceFile),
      App(definition) { app = definition; },
      wx: {
        ...wxAccount(OUMOU_APP_ID, envVersion),
        cloud: { init: ({ env }) => initialized.push(env) },
        getStorageSync() {},
        removeStorageSync() {},
      },
      console: { info() {}, error() {} },
    }, { filename: sourceFile });
    app.onLaunch();
    return app.globalData;
  };

  assert.equal(launch('develop').environmentReady, true);
  assert.equal(launch('release').environmentReady, false);
  assert.deepEqual(initialized, ['omo-new-staging-d8fzvpuu8a129872']);
});
