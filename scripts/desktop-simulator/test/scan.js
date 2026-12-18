'use strict';
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const path = require('node:path');
const { VEHICLE } = require('../simulation');
const { until } = require('./clients');

// Decode the actual Edge image before substituting only the developer
// tool's camera response. The rider page, HTTP calls and order are real
// local simulator components. No camera, login or cloud app is invoked.
async function scanAndCancel(c, wx, automatorDir) {
  const load = createRequire(path.join(automatorDir, 'package.json'));
  const QR = load('qrcode-reader');
  const Jimp = load('jimp');
  await c.press('qr');
  const bitmap = (await Jimp.read(await c.ctl.locator('.qr img').screenshot())).bitmap;
  const value = await new Promise((resolve, reject) => {
    const decoder = new QR();
    decoder.callback = (err, result) => err ? reject(Error('模拟车码无法识别')) : resolve(result.result);
    decoder.decode(bitmap);
  });
  assert.equal(value, VEHICLE);
  await c.snap(c.ctl, 'K-qr');
  await c.ctl.getByRole('button', {name:'关闭窗口'}).click();
  const scan = async result => {
    await wx.mockWxMethod('scanCode', {errMsg:'scanCode:ok',scanType:'QR_CODE',result});
    await c.tap('scan');
  };
  let waiting;
  try {
    await scan('UNKNOWN_LOCAL_VEHICLE');
    await until(c.currentError, e=>e?.includes('只可选择'), '拒绝无效车码');
    await c.checkText(c.ops, 'phase', '尚未取车');
    await c.tap('message');
    await c.syncAfterError();
    await scan(value);
    waiting = await c.observe('K 识别模拟车码', 'waiting', '待上车');
  } finally {
    await wx.restoreWxMethod('scanCode');
  }
  await c.wxSnap('K-waiting');
  assert.equal(waiting.vehicle, VEHICLE);
  assert.equal(waiting.canCancel, true);
  await c.tap('cancel');
  await c.wxWait(d=>d.phase==='cancelled' && d.available, '取消后恢复可租');
  for (const page of [c.ctl,c.ops]) {
    await c.checkText(page, 'phase', '已取消');
    await c.checkText(page, 'order-number', waiting.orderNo);
  }
  await c.checkText(c.ops, 'availability', '可租用');
  await c.admin('tab-orders');
  const row=c.ops.locator('.order-table tbody tr').filter({hasText:waiting.orderNo});
  await row.getByText('已取消').waitFor();
  await c.snap(c.ops, 'K-cancelled');
  await c.admin('tab-map');
  c.save('K-results',{vehicle:VEHICLE,order:waiting.orderNo,camera:'mock',decodedEdgeCode:true,
    invalidRejected:true,cancelled:true,available:true});
}
module.exports = { scanAndCancel };
