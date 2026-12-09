const OUMOU_APP_ID = 'wx5a2a75a6b09155e7';

function usesWechatPhoneLogin(wxApi) {
  return wxApi.getAccountInfoSync?.()?.miniProgram?.appId === OUMOU_APP_ID;
}

module.exports = { usesWechatPhoneLogin };
