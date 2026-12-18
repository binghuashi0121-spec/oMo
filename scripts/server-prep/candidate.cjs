'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const assert=require('node:assert/strict');
const hash=data=>createHash('sha256').update(data).digest('hex');
const root=path.resolve(__dirname,'../..');

function directory(folder) {
  if(!fs.existsSync(folder))fs.mkdirSync(folder,{mode:0o700});
  assert(fs.lstatSync(folder).isDirectory());
}

// Fail closed on extra files, links, mismatching data or an existing partial release.
function candidate(label,files){
  const names=Object.keys(files);
  for(const name of names)assert(/^[.a-zA-Z0-9_/-]+$/.test(name)&&!name.startsWith('/')&&
    !name.includes('..')&&!name.endsWith('/')&&!name.includes('//'));
  const manifest=names.map(name=>hash(files[name])+'  '+name+'\n').join('');
  const folder=path.join(root,'.local-workspace','server-prep',label+'-'+hash(manifest).slice(0,12));
  directory(path.dirname(path.dirname(folder)));
  directory(path.dirname(folder));
  const existing=fs.existsSync(folder);
  directory(folder);
  const allowed=new Set();
  for(const [name,contents] of Object.entries({...files,SHA256SUMS:manifest})){
    const file=path.join(folder,name);
    let parent=folder;
    for(const part of name.split('/').slice(0,-1)){
      parent=path.join(parent,part);
      if(!existing)directory(parent);
      assert(fs.lstatSync(parent).isDirectory());
      allowed.add(parent);
    }
    if(!existing)fs.writeFileSync(file,contents,{flag:'wx',mode:0o600});
    const stat=fs.lstatSync(file);
    assert(stat.isFile() && stat.nlink===1 && hash(fs.readFileSync(file))===hash(contents));
    allowed.add(file);
  }
  function verify(dir){
    for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
      const file=path.join(dir,entry.name);
      assert(allowed.delete(file));
      if(entry.isDirectory())verify(file);
    }
  }
  verify(folder);
  assert.equal(allowed.size,0);
  return folder;
}
module.exports={candidate,root};
