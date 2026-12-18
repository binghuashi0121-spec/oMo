'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { verify } = require('./verify');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omo-fixture-site-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const a = dir + '/source', b = dir + '/restore', archive = dir + '/fixture.tar';
  for (const p of ['var/www/example-site/data', 'etc/nginx/sites-enabled', 'etc/nginx/sites-available']) {
    fs.mkdirSync(a + '/' + p, { recursive: true });
  }
  fs.symlinkSync('/var/www/example-site', a + '/var/www/example-alias');
  fs.symlinkSync('../sites-available/show', a + '/etc/nginx/sites-enabled/show');
  fs.writeFileSync(a + '/etc/nginx/nginx.conf', 'http { include sites-enabled/*; }');
  fs.writeFileSync(a + '/etc/nginx/sites-available/show', 'server { root /var/www; }');
  fs.writeFileSync(a + '/var/www/example-site/index.html', '<h1>fixture</h1>');
  fs.writeFileSync(a + '/var/www/example-site/data/projects.json', '[{"name":"fixture"}]');
  fs.writeFileSync(a + '/var/www/example-site/clip.mp4', Buffer.alloc(130000, 7));
  fs.mkdirSync(b);
  execFileSync('tar', ['-cf', archive, '-C', a, 'etc/nginx', 'var/www/example-site', 'var/www/example-alias']);
  execFileSync('tar', ['-xpf', archive, '-C', b]);
  return { a, b };
}

test('合成站点独立归档恢复，保留绝对路径链接、相对配置链接和多块文件', t => {
  const { a, b } = fixture(t);
  const report = verify(a, b);
  assert.equal(report.siteFiles, 3);
  assert.match(report.sha256, /^[0-9a-f]{64}$/);
  assert.equal(fs.readlinkSync(b + '/var/www/example-alias'), '/var/www/example-site');
});

test('拒绝同目录和硬链接冒充独立副本', t => {
  const { a, b } = fixture(t);
  assert.throws(() => verify(a, a), /SEPARATE_COPIES/);
  const file = '/var/www/example-site/index.html';
  fs.unlinkSync(b + file);
  fs.linkSync(a + file, b + file);
  assert.throws(() => verify(a, b), /SHARED_FILE/);
});

test('相同大小的视频内容被改动仍会被检出', t => {
  const { a, b } = fixture(t);
  fs.writeFileSync(b + '/var/www/example-site/clip.mp4', Buffer.alloc(130000, 8));
  assert.throws(() => verify(a, b), /MISMATCH/);
});

test('缺失站点配置或权限变化均不通过', t => {
  const { a, b } = fixture(t);
  const config = b + '/etc/nginx/nginx.conf';
  fs.chmodSync(config, (fs.statSync(config).mode & 0o777) ^ 0o200);
  assert.throws(() => verify(a, b), /MISMATCH/);
  fs.unlinkSync(b + '/etc/nginx/sites-available/show');
  assert.throws(() => verify(a, b), /MISSING_VHOST/);
});

test('链接指向其他路径或目录替身时停止，不读取链接目标', t => {
  const { a, b } = fixture(t);
  fs.unlinkSync(b + '/var/www/example-alias');
  fs.symlinkSync('/unrelated', b + '/var/www/example-alias');
  assert.throws(() => verify(a, b), /WRONG_SITE_LINK/);
  fs.renameSync(b + '/etc', b + '/other');
  fs.symlinkSync('other', b + '/etc');
  assert.throws(() => verify(a, b), /INVALID_PARENT/);
});

function capture(a,b) {
  // Only synthetic source trees reach this subprocess. It never invokes
  // the production command-line entry or creates a network connection.
  const child = require('node:child_process').spawnSync('python3', ['-B','-c',
    'import sys,io,json,capture; out=io.BytesIO(); report=capture.capture(sys.argv[1],out); '+
    'print(json.dumps(report),file=sys.stderr); sys.stdout.buffer.write(out.getvalue())',a],
    {cwd:__dirname});
  if(child.status!==0)throw new Error(child.stderr.toString());
  const report=JSON.parse(child.stderr.toString());
  assert.equal(report.archiveSHA256,require('node:crypto').createHash('sha256').update(child.stdout).digest('hex'));
  execFileSync('tar',['-xpf','-','-C',b],{input:child.stdout});
  return report;
}

test('白名单归档保留父目录权限、启用的模块和原链接，不带出同级站点', t=>{
  const {a,b}=fixture(t);
  const restored=b+'-captured';
  fs.mkdirSync(restored);
  fs.chmodSync(a+'/var/www',0o750);
  fs.mkdirSync(a+'/var/www/unrelated');
  fs.writeFileSync(a+'/var/www/unrelated/other.html','unrelated');
  fs.mkdirSync(a+'/etc/nginx/modules-enabled');
  const ext='/usr/share/nginx/modules-available/demo.conf';
  fs.mkdirSync(path.dirname(a+ext),{recursive:true});
  fs.writeFileSync(a+ext,'# module reference');
  fs.symlinkSync(ext,a+'/etc/nginx/modules-enabled/demo.conf');
  const r=capture(a,restored);
  assert.equal(r.siteFiles,3);
  assert.equal(r.moduleConfigs,1);
  assert.equal(fs.existsSync(restored+'/var/www/unrelated'),false);
  assert.equal(verify(a,restored).siteFiles,3);
  fs.chmodSync(restored+'/var/www',0o755);
  assert.throws(()=>verify(a,restored),/MISMATCH/);
});

test('白名单归档阻止外部链接、未审查的外部配置、私密文件及硬链接',t=>{
  const {a,b}=fixture(t);
  const file=a+'/var/www/example-site/data/injected';
  fs.symlinkSync('/etc/other',file);
  assert.throws(()=>capture(a,b),/OUTSIDE_LINK/);
  fs.unlinkSync(file);
  fs.linkSync(a+'/var/www/example-site/index.html',file);
  assert.throws(()=>capture(a,b),/HARDLINK/);
  fs.unlinkSync(file);
  fs.writeFileSync(file+'.key','fixture only');
  assert.throws(()=>capture(a,b),/PRIVATE_OR_UNSAFE_NAME/);
  fs.unlinkSync(file+'.key');
  fs.appendFileSync(a+'/etc/nginx/nginx.conf',' include /opt/unreviewed/*;');
  assert.throws(()=>capture(a,b),/EXTERNAL_INCLUDE/);
});

test('接收端拒绝错误来源摘要和目录越界，校验后才可登记，已有副本不覆盖',t=>{
  const {b}=fixture(t);
  execFileSync('python3',['-B','-c',`
import sys,os,io,receive
fd=os.open(sys.argv[1],os.O_DIRECTORY|os.O_RDONLY)
name, sha=receive.receive(fd,io.BytesIO(bytes(2048)))
for n,s in [(name,"0"*64),("../"+name,sha)]:
    try: receive.confirm(fd,n,s)
    except ValueError: pass
    else: raise RuntimeError("must refuse")
assert receive.confirm(fd,name,sha).endswith(".tar")
name, sha=receive.receive(fd,io.BytesIO(bytes(2048)))
try: receive.confirm(fd,name,sha)
except FileExistsError: pass
else: raise RuntimeError("must refuse")
os.close(fd)
`,b],{cwd:__dirname});
});
