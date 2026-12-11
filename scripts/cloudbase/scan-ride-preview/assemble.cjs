const fs = require('node:fs');
const path = require('node:path');

function editTemplate(destination, page, edit) {
  const file = path.join(destination, 'pages', page, page + '.wxml');
  let template = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  function replace(old, next) {
    if (template.split(old).length !== 2) throw new Error('Unexpected template in ' + page);
    template = template.replace(old, () => next);
  }
  function section(first, following, next) {
    const a = template.indexOf(first), b = template.indexOf(following, a + first.length);
    if (a < 0 || b < 0) throw new Error('Missing template section in ' + page);
    replace(template.slice(a, b), next + '\n');
  }
  edit(replace, section);
  fs.writeFileSync(file, template);
}

module.exports = function overlayRide(destination, appConfig) {
  for (const dir of ['pages', 'utils']) fs.cpSync(path.join(__dirname, dir), path.join(destination, dir), { recursive: true });
  // All bridge calls in this private build target the native test function. Exclude separate cash-desk pages.
  appConfig.pages = appConfig.pages.filter(p => !['pages/payment_acceptance/payment_acceptance', 'pages/zhifu/zhifu'].includes(p));
  editTemplate(destination, 'shouye2', replace => {
    replace('wx:if="{{simulationAvailable}}"', 'wx:if="{{false}}"');
  });
  editTemplate(destination, 'querenyongche1', replace => {
    replace('需预付', '实际扣款');
    replace('fee-number">200', 'fee-number">0');
    replace('还车后退还剩余预付款', '模拟行程按规则结算');
    replace('<text class="text_9">确认用车</text>',
      '<text class="text_9">{{working ? "正在加载…" : (ready ? buttonText : "重新识别模拟车")}}</text>');
    replace('<view class="oMo-flex-col oMo-justify-start oMo-items-center text-wrapper_4',
      '<view wx:if="{{error}}" role="alert">{{error}}</view>\n  <view class="oMo-flex-col oMo-justify-start oMo-items-center text-wrapper_4');
  });
  editTemplate(destination, 'jinhangzhong', (replace, section) => {
    section('    <view class="map-frame">', '    <view class="parking-banner', '');
    replace('<view class="map-placeholder">', '<view wx:if="{{isTempParking}}">');
    replace('class="parking-banner {{isTempParking ? \'show\' : \'\'}}"', 'class="parking-banner show" style="position:relative;"');
    section('    <view class="content-card" wx:if="{{simulationAvailable}}">', '    <view class="content-card">',
      '<view wx:if="{{error}}" class="content-card"><text role="alert">{{error}}</text><button bindtap="refresh">刷新原单</button></view>');
    replace('停车期间正常计费，请确保车辆停稳', '{{stage === "resumed" ? "本次临停已结束，可以还车" : (isTempParking ? "关闭此开关恢复行驶" : "打开此开关进入临时停车")}}');
    replace('disabled="{{parkingSubmitting || isLoading}}"', 'disabled="{{!confirmed || stage === \'resumed\' || parkingSubmitting || isLoading}}"');
    section('      <button class="btn-emergency"', '      <button class="btn-end"', '');
    replace('class="btn-end" bindtap=', 'class="btn-end" disabled="{{!confirmed || stage !== \'resumed\' || isLoading || parkingSubmitting}}" bindtap=');
  });
};
