'use strict';
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { DATA } = require('./room');
const { HOST, BASE } = require('./server');

// Only fixed macOS application identifiers and the generated local project.
// Do not redirect to the default browser, open an external URL or use a shell.
async function openDesktop(run = promisify(execFile), platform = process.platform, base = BASE, directory = DATA) {
  if (platform !== 'darwin') return ['自动打开适用于 macOS，请手动用 Edge 和微信开发者工具打开本机演练。'];
  const root = 'http://' + HOST + ':';
  const results = await Promise.allSettled([
    run('/usr/bin/open', ['-b', 'com.microsoft.edgemac', root+base+'/', root+(base+1)+'/'], {timeout:10000}),
    run('/Applications/wechatwebdevtools.app/Contents/MacOS/cli',
      ['open', '--project', path.join(directory, 'wechat-preview')], {timeout:30000})
  ]);
  const warnings = [];
  if (results[0].status === 'rejected') warnings.push('未能自动打开 Microsoft Edge，请用 Edge 打开控制台和只读运营后台。');
  if (results[1].status === 'rejected') warnings.push('未能自动打开微信开发者工具，请手动导入本机 wechat-preview 目录。');
  return warnings;
}
module.exports = { openDesktop };
