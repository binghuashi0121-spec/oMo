'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { Simulation, STEP, fields, assert, replay, MAX_CONTINUOUS_MS, MAX_ACTIONS } = require('./simulation');
const { sites } = require('./routes');
const DATA = path.resolve(__dirname, '../../.local-workspace/desktop-simulator');
const randomRun = () => randomBytes(6).toString('hex');

class Room {
  constructor(directory = path.join(DATA, 'records'), clock = performance) {
    this.directory = directory;
    fs.mkdirSync(directory, { recursive:true, mode:0o700 });
    this.clock = clock;
    this.newScene('lake');
  }
  newScene(site) {
    this.sim = new Simulation({ run:randomRun(), site, epoch:Date.now() });
    this.lastWall = this.clock.now();
    this.fraction = 0;
    this.saved = -1;
  }
  sync() {
    const n = this.clock.now(), wall = Math.max(0, n - this.lastWall);
    this.lastWall = n;
    const sim = this.sim;
    if (sim.paused) return;
    const remaining = MAX_CONTINUOUS_MS - (sim.now - sim.runningSince);
    // Never bill a sleeping laptop. A late timer at 60× must also stop
    // exactly at the replay limit, even if its last tick spans that limit.
    if (wall <= 30000 && remaining > 0 && sim.history.length < MAX_ACTIONS) {
      this.fraction += wall * sim.rate;
      const ms = Math.min(remaining, Math.floor(this.fraction / STEP) * STEP);
      this.fraction -= ms;
      if (ms) sim.advance(ms);
      if (ms < remaining) return;
    }
    this.fraction = 0;
    sim.action('console', { id:'sleep_' + randomRun(), type:'clock', run:sim.seed.run,
      order:sim.trip?.id ?? null, rev:sim.rev, args:{paused:true,rate:sim.rate} });
  }
  save() {
    const sim = this.sim;
    if (!sim.history.length || this.saved === sim.rev + ':' + sim.now) return;
    const file = path.join(this.directory, sim.seed.run + '.json');
    const tmp = file + '.' + randomRun() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(sim.archive()), { flag:'wx', mode:0o600 });
    fs.renameSync(tmp,file);
    this.saved = sim.rev + ':' + sim.now;
  }
  reset(input) {
    fields(input,['run','rev','site','confirm']);
    assert(input.run === this.sim.seed.run && input.rev === this.sim.rev, '场景已更新，请重新确认');
    assert(typeof input.site === 'string' && Object.hasOwn(sites,input.site) && input.confirm === 'RESET_LOCAL',
      '请先确认仅重置本场演练',400);
    this.save();
    this.newScene(input.site);
  }
  records() {
    return fs.readdirSync(this.directory).filter(f=>/^[a-f0-9]{12}\.json$/.test(f))
      .map(file=>({run:file.slice(0,12),mtime:fs.statSync(path.join(this.directory,file)).mtimeMs}))
      .filter(x=>x.run !== this.sim.seed.run).sort((a,b)=>b.mtime-a.mtime).slice(0,30);
  }
  check(input) {
    fields(input,['run']);
    assert(typeof input.run === 'string' && /^[a-f0-9]{12}$/.test(input.run),'无效演练编号',400);
    if (input.run === this.sim.seed.run) return replay(this.sim.archive());
    const file=path.join(this.directory,input.run+'.json');
    assert(fs.existsSync(file) && fs.lstatSync(file).isFile(),'没有找到本机记录',404);
    return replay(JSON.parse(fs.readFileSync(file,'utf8')));
  }
}

module.exports = { Room, DATA };
