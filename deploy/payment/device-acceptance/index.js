'use strict';
const cloud = require('wx-server-sdk');
const { createHandler } = require('./handler');
const { ENV } = require('./cashier');
const { cloudStore } = require('./store');
const { createWechatPayProvider } = require('./shared/wechatPayProvider');
const { prepareRuntimeSecrets } = require('./shared/runtime-secrets');

cloud.init({ env: ENV });
let dependencies;
const handler = createHandler(() => {
  if (dependencies) return dependencies;
  const material = prepareRuntimeSecrets(process.env);
  try {
    const provider = createWechatPayProvider({ env: material.env });
    dependencies = { env: process.env, store: cloudStore(cloud.database(),{wechat:true}), provider };
    return dependencies;
  } finally { material.cleanup(); }
});
exports.main = event => handler(event, () => cloud.getWXContext());
