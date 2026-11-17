const { createWechatPayProvider } = require('../../omo-mqtt-bridge/wechatPayProvider');
const { createPaymentIdentityVerifier } = require('../../omo-mqtt-bridge/paymentIdentity');
const { meterPolicy } = require('../../omo-mqtt-bridge/billingEvidence');
const { acceptancePolicy } = require('../../omo-mqtt-bridge/paymentAcceptance');
const { RULES_VERSION } = require('../../omo-mqtt-bridge/paymentService');
const TARGETS = { staging: 'omo-platform-staging-d5a30d0fd8f', production: 'omo-mqtt-prod-2g4zisao87d6ec54' };
function checkConfig(target, env = process.env, mode = 'rental') {
  if (!TARGETS[target] || env.TCB_ENV !== TARGETS[target]) throw new Error('Explicit target environment must match TCB_ENV; no fallback is allowed');
  if (!['rental', 'acceptance'].includes(mode) || (mode === 'acceptance' && target !== 'staging')) throw new Error('Acceptance is staging-only');
  const blockers = [];
  if (env.WECHAT_APP_ID !== 'wx6443442c17eb3220') blockers.push('WECHAT_APP_ID');
  if (env.WECHAT_PAY_ENABLED !== 'true') blockers.push('merchant_provider_disabled');
  if (env.WECHAT_PAY_LIVE_APPROVED !== 'true') blockers.push('live_acceptance_not_approved');
  if (env.WECHAT_PAY_RULES_VERSION !== RULES_VERSION) blockers.push('money_rules_version');
  if (mode === 'rental') { try { meterPolicy(env); } catch { blockers.push('server_odometer_policy_not_verified'); } }
  else { try { acceptancePolicy(env); } catch { blockers.push('acceptance_authorization_or_isolation_not_ready'); } }
  try { if (!createPaymentIdentityVerifier(env).enabled) blockers.push('signed_payment_identity_not_configured'); } catch { blockers.push('signed_payment_identity_configuration_invalid'); }
  let provider;
  try { provider = createWechatPayProvider({env}); } catch { blockers.push('merchant_credentials_or_https_callback_configuration_invalid'); }
  if (!provider?.enabled) blockers.push('merchant_credentials_unavailable');
  return { target, mode, envId: TARGETS[target], canProcessPayments: Boolean(provider?.enabled) && env.WECHAT_PAY_LIVE_APPROVED === 'true' && env.WECHAT_PAY_RULES_VERSION === RULES_VERSION,
    acceptAcceptanceOrders: mode === 'acceptance' && blockers.length === 0,
    acceptNewOrders: mode === 'rental' && env.WECHAT_PAY_ACCEPT_NEW_ORDERS === 'true' && blockers.length === 0, blockers,
    externalChecksRequired: ['merchant_and_appid_association', 'database_backend_only_rules', 'trusted_identity_gateway', 'public_callback_delivery', 'mobile_payment_refund_acceptance', ...(mode === 'rental' ? ['vehicle_safe_idle_release'] : ['payer_receipt_evidence', 'merchant_test_scenario_permission', 'campaign_limit_backend_only'])] };
}
if (require.main === module) {
  try {
    const target=process.argv[process.argv.indexOf('--target')+1];
    if(!process.argv.includes('--target'))throw new Error('Usage: node scripts/payment/check-config.js --target staging|production [--require-ready]');
    const mode=process.argv.includes('--mode')?process.argv[process.argv.indexOf('--mode')+1]:'rental';
    const result=checkConfig(target,process.env,mode);console.log(JSON.stringify(result,null,2));
    if(process.argv.includes('--require-ready')&&!(result.acceptNewOrders || result.acceptAcceptanceOrders))process.exitCode=2;
  } catch(err) { console.error(err.message);process.exitCode=1; }
}
module.exports={checkConfig};
