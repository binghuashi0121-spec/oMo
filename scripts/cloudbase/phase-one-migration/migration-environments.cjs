'use strict';
const { MINI_PROGRAM_APP_ID, OUMOU_APP_ID, detectRuntimeEnvironment } =
  require('../../../omo-mini-program/config/environments');

function developmentEnv(appId) {
  return detectRuntimeEnvironment({ getAccountInfoSync: () => ({ miniProgram: { appId, envVersion: 'develop' } }) }).cloudEnvId;
}

const SOURCE_ENV = developmentEnv(MINI_PROGRAM_APP_ID);
const TARGET_ENV = developmentEnv(OUMOU_APP_ID);
const REGION = 'ap-shanghai';

if (!SOURCE_ENV || !TARGET_ENV || SOURCE_ENV === TARGET_ENV) {
  throw new Error('CloudBase migration requires distinct source and target environments');
}

module.exports = { SOURCE_ENV, TARGET_ENV, TARGET_APP_ID: OUMOU_APP_ID, REGION };
if (require.main === module) console.log(JSON.stringify({ envId: SOURCE_ENV, region: REGION }));
