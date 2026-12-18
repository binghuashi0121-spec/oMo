'use strict';

// Compare two already extracted, offline trees. Do not follow a link into the
// running host, execute Nginx, display configuration or unpack arbitrary input.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');

function requireCheck(value, code) {
  if (!value) throw new Error(code);
}

function digest(file) {
  const hash = createHash('sha256');
  const buf = Buffer.alloc(64 * 1024);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null))) hash.update(buf.subarray(0, n));
  } finally { fs.closeSync(fd); }
  return hash.digest('hex');
}

function inventory(root) {
  const entries = new Map();
  const files = new Set();
  let siteFiles = 0, bytes = 0;
  function walk(name) {
    const file = path.join(root, name);
    const stat = fs.lstatSync(file);
    const attributes = { mode: stat.mode & 0o7777, uid: stat.uid, gid: stat.gid };
    if (stat.isSymbolicLink()) {
      entries.set(name, { ...attributes, link: fs.readlinkSync(file) });
    } else if (stat.isDirectory()) {
      entries.set(name, { ...attributes, directory: true });
      for (const child of fs.readdirSync(file).sort()) walk(name + '/' + child);
    } else {
      requireCheck(stat.isFile(), 'UNSUPPORTED_FILE');
      requireCheck(!/\.(?:key|pem|pfx|p12)$|(?:^|\/)\.env(?:\.|$)/i.test(name), 'SEPARATE_PRIVATE_MATERIAL');
      files.add(stat.dev + ':' + stat.ino);
      entries.set(name, { ...attributes, size: stat.size, sha256: digest(file) });
      if (name.startsWith('var/www/example-site/')) { siteFiles++; bytes += stat.size; }
    }
  }
  for (const parent of ['var', 'var/www', 'etc']) {
    requireCheck(fs.lstatSync(path.join(root, parent)).isDirectory(), 'INVALID_PARENT');
  }
  const parent = fs.lstatSync(path.join(root,'var/www'));
  entries.set('var/www',{mode:parent.mode & 0o7777,uid:parent.uid,gid:parent.gid,directory:true});
  walk('var/www/example-alias');
  walk('var/www/example-site');
  walk('etc/nginx');
  const link = entries.get('var/www/example-alias').link;
  requireCheck(link && path.posix.resolve('/var/www', link) === '/var/www/example-site', 'WRONG_SITE_LINK');
  for (const [name,e] of entries) {
    if (!e.link || name==='var/www/example-alias') continue;
    const dest=path.posix.resolve('/',path.posix.dirname(name),e.link).slice(1);
    const moduleLink=name.startsWith('etc/nginx/modules-enabled/') &&
      /^usr\/share\/nginx\/modules-available\/[\w.-]+\.conf$/.test(dest);
    const base=name.startsWith('etc/nginx/')?'etc/nginx/':'var/www/example-site/';
    requireCheck(moduleLink || dest.startsWith(base), 'OUTSIDE_LINK');
    if(moduleLink && !entries.has(dest)){
      for(const component of ['usr','usr/share','usr/share/nginx','usr/share/nginx/modules-available'])
        requireCheck(fs.lstatSync(path.join(root,component)).isDirectory(),'INVALID_PARENT');
      requireCheck(fs.lstatSync(path.join(root,dest)).isFile(),'MISSING_MODULE');
      walk(dest);
    }
    if(!name.startsWith('etc/nginx/sites-enabled/'))
      requireCheck(entries.has(dest) && !entries.get(dest).link,'UNRESOLVED_LINK');
  }
  requireCheck(entries.get('var/www/example-site/index.html')?.size > 0 &&
    [...entries].some(([p, e]) => p.startsWith('var/www/example-site/') && p.endsWith('/projects.json') && e.size > 0),
    'MISSING_SITE_CONTENT');
  requireCheck(entries.get('etc/nginx/nginx.conf')?.size > 0, 'NO_NGINX_CONFIG');
  const enabled = [...entries].filter(([p]) => /^etc\/nginx\/sites-enabled\/[^/]+$/.test(p));
  requireCheck(enabled.length > 0, 'NO_ENABLED_SITE');
  for (const [, e] of enabled) {
    const target = e.link && path.posix.resolve('/etc/nginx/sites-enabled', e.link).slice(1);
    requireCheck(e.size > 0 || (target && target.startsWith('etc/nginx/') && entries.get(target)?.size > 0),
      'MISSING_VHOST');
  }
  return { entries, files, siteFiles, bytes };
}

function verify(reference, restored) {
  const roots = [reference, restored].map(root => fs.realpathSync(root));
  requireCheck(roots.every((r, i) => r !== '/' && !(roots[1-i] + '/').startsWith(r + '/')), 'SEPARATE_COPIES_REQUIRED');
  const source = inventory(roots[0]);
  const copy = inventory(roots[1]);
  for (const inode of source.files) requireCheck(!copy.files.has(inode), 'SHARED_FILE');
  requireCheck(isDeepStrictEqual(source.entries, copy.entries), 'RESTORE_MISMATCH');
  return { siteFiles: copy.siteFiles, siteBytes: copy.bytes, matchedEntries: copy.entries.size,
    sha256: createHash('sha256').update(JSON.stringify([...copy.entries])).digest('hex') };
}

if (require.main === module) {
  try {
    requireCheck(process.argv.length === 4, 'TWO_OFFLINE_ROOTS_REQUIRED');
    console.log(JSON.stringify(verify(process.argv[2], process.argv[3])));
  } catch (error) {
    console.error('恢复副本验证失败', /^[A-Z_]+$/.test(error.message) ? error.message : 'CHECK_INPUT');
    process.exitCode = 1;
  }
}
module.exports = { verify };
