const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const ROOT = path.resolve(__dirname, '../..');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const ROOTS = ['omo-mqtt-bridge', 'omo-mini-program', 'omo-admin-api', 'omo-admin-web', 'scripts', 'docs', 'deploy'];
const OMIT = new Set(['node_modules', 'dist', 'coverage', 'test-results', 'playwright-report', '__pycache__', '.git', '.secrets', '.local-workspace']);
function collect(root, relative = '', output = [], excluded = []) {
  const directory = path.join(root, relative);
  for (const item of fs.readdirSync(directory, { withFileTypes: true }).sort((a,b)=>a.name.localeCompare(b.name))) {
    const name = relative ? `${relative}/${item.name}` : item.name;
    if (!relative && !ROOTS.includes(item.name) && !['package.json','package-lock.json','README.md','.gitignore'].includes(item.name)) continue;
    if (OMIT.has(item.name) || (item.name.startsWith('.env') && !item.name.endsWith('.example')) ||
        /(?:\.local\.[^.]+|\.log|\.pem|\.key|\.p12|\.pfx|\.pyc|\.tsbuildinfo|\.zip|\.pdf)$/.test(item.name) ||
        ['project.config.json','project.private.config.json'].includes(item.name)) { excluded.push(name); continue; }
    if (item.isSymbolicLink()) throw new Error(`Source symlink requires review: ${name}`);
    if (item.isDirectory()) collect(root, name, output, excluded);
    else if (item.isFile()) {
      const bytes = fs.readFileSync(path.join(root, name));
      if (/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(bytes.toString('utf8'))) throw new Error(`Private key material detected in source: ${name}`);
      output.push({ path: name, sha256: sha(bytes), executable: Boolean(fs.statSync(path.join(root,name)).mode & 0o100), bytes });
    }
  }
  return { output, excluded };
}
function git(args) { return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).trim(); }
function createSnapshot(outputDir, { root = ROOT, label = 'local-review' } = {}) {
  if (fs.existsSync(outputDir)) throw new Error('Snapshot output already exists');
  if (path.resolve(root) === path.resolve(outputDir) || path.resolve(root).startsWith(path.resolve(outputDir) + path.sep)) throw new Error('Output cannot contain source root');
  const { output, excluded } = collect(root);
  if (!output.length) throw new Error('No source files found');
  const files = Object.fromEntries(output.map(file=>[file.path, file.sha256]));
  const executableFiles = output.filter(file=>file.executable).map(file=>file.path);
  const objectFormat = git(['rev-parse','--show-object-format']);
  const tree = Object.fromEntries(git(['ls-tree','-r','HEAD']).split('\n').filter(Boolean).map(line=>{
    const [metadata,filename]=line.split('\t');const [mode,,oid]=metadata.split(' ');return [filename,{mode,oid}];
  }));
  const sourceMatchesGit = output.every(file=>{
    const oid=crypto.createHash(objectFormat).update(`blob ${file.bytes.length}\0`).update(file.bytes).digest('hex');
    return tree[file.path]?.oid===oid && (tree[file.path].mode==='100755')===file.executable;
  });
  const status = git(['status','--porcelain=v1','--untracked-files=all']);
  const manifest = { version: 1, status: 'LOCAL_SOURCE_SNAPSHOT_NOT_DEPLOYED', label,
    createdAt: new Date().toISOString(), gitHead: git(['rev-parse','HEAD']), gitBranch: git(['branch','--show-current']),
    workspaceDirty: Boolean(status), sourceMatchesGit, workspaceStatusSha256: sha(status),
    files, executableFiles, sourceDigest: sha(JSON.stringify({files,executableFiles})), excluded,
    buildRuntime: { node:process.version, platform:process.platform, arch:process.arch },
    reproducibility: 'SOURCE_AND_LOCKFILES_CAPTURED_VERIFY_BUILD_AND_ALL_FUNCTION_LOCKFILES_BEFORE_DEPLOYMENT',
    runtimeConfiguration: 'EXTERNAL_NOT_INCLUDED', acceptance: 'NOT_INFERRED_FROM_SNAPSHOT' };
  const temporary = `${outputDir}.partial-${process.pid}`;
  if (fs.existsSync(temporary)) throw new Error('Partial output already exists');
  fs.mkdirSync(path.join(temporary,'source'), {recursive:true,mode:0o700});
  try {
    for (const file of output) {
      const destination = path.join(temporary,'source',file.path);
      fs.mkdirSync(path.dirname(destination), {recursive:true,mode:0o700});
      fs.writeFileSync(destination,file.bytes,{mode:file.executable?0o700:0o600,flag:'wx'});
      if (sha(fs.readFileSync(path.join(root,file.path))) !== file.sha256) throw new Error(`Source changed during snapshot: ${file.path}`);
    }
    // Detect changes after an earlier file was copied as well.
    const current = collect(root).output;
    if (JSON.stringify(Object.fromEntries(current.map(file=>[file.path,file.sha256]))) !== JSON.stringify(files) ||
        JSON.stringify(current.filter(file=>file.executable).map(file=>file.path)) !== JSON.stringify(executableFiles)) throw new Error('Source changed during snapshot; retry');
    fs.writeFileSync(path.join(temporary,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{mode:0o600,flag:'wx'});
    fs.renameSync(temporary,outputDir);
  } catch (err) { fs.rmSync(temporary,{recursive:true,force:true}); throw err; }
  return manifest;
}
function verifySnapshot(directory) {
  const m = JSON.parse(fs.readFileSync(path.join(directory,'manifest.json'),'utf8'));
  if (m.version !== 1 || m.status !== 'LOCAL_SOURCE_SNAPSHOT_NOT_DEPLOYED' || sha(JSON.stringify({files:m.files,executableFiles:m.executableFiles})) !== m.sourceDigest) throw new Error('Invalid snapshot manifest');
  const source = path.join(directory,'source');
  const expectedRoots = [...new Set(Object.keys(m.files).map(file=>file.split('/')[0]))].sort();
  if (JSON.stringify(fs.readdirSync(source).sort()) !== JSON.stringify(expectedRoots)) throw new Error('Unexpected snapshot root files');
  const actual = collect(source);
  const actualFiles = Object.fromEntries(actual.output.map(file=>[file.path,file.sha256]));
  if (actual.excluded.length || JSON.stringify(actualFiles) !== JSON.stringify(m.files) ||
      JSON.stringify(actual.output.filter(file=>file.executable).map(file=>file.path)) !== JSON.stringify(m.executableFiles)) throw new Error('Snapshot source digest mismatch or extra excluded files');
  return { verified: true, status: m.status, sourceDigest: m.sourceDigest, files: Object.keys(m.files).length, gitHead: m.gitHead, workspaceDirty: m.workspaceDirty, sourceMatchesGit:m.sourceMatchesGit };
}
if (require.main === module) {
  try { const [mode, directory, label] = process.argv.slice(2);
    if (!directory || !['create','verify'].includes(mode)) throw new Error('Usage: node scripts/release/source-snapshot.js create|verify <directory> [label]');
    const m = mode === 'create' ? createSnapshot(path.resolve(directory), {label}) : null;
    console.log(JSON.stringify(m ? {status:m.status,sourceDigest:m.sourceDigest,files:Object.keys(m.files).length,workspaceDirty:m.workspaceDirty} : verifySnapshot(path.resolve(directory)),null,2));
  } catch (err) { console.error(err.message); process.exitCode=1; }
}
module.exports = { createSnapshot, verifySnapshot };
