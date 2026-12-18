'use strict';
const { Simulation, VEHICLE } = require('../simulation');

function fixture(site) {
  const sim = new Simulation({run: 'test1234', epoch: 1797091200000, site});
  let num = 0;
  const message = (type, args = type === 'end'
    ? { totalCents: sim.viewOrder(sim.trip)?.fee?.total, meters: sim.trip?.meters }
    : {}) => ({
    id: 'request_' + (++num), run: sim.seed.run, order: sim.trip?.id ?? null, rev: sim.rev, type, args
  });
  const rider = (type,args) => sim.action('rider',message(type,args));
  const control = (type,args) => sim.action('console',message(type,args));
  const step = seconds => control('step',{ms: seconds * 1000});
  const board = () => { rider('reserve',{vehicle:VEHICLE}); rider('start'); };
  const instant = () => control('profile',{mode:'instant'});
  const inject = (key,on=true) => control('inject',{key,on});
  return { sim, message, rider, control, step, board, instant, inject };
}

const samples = [
  { name:'A', drives:[120,120,120], stops:[180,180], wait:0, meters:1200, minutes:12,
    fare:[600,1000,0,1600] },
  { name:'B', drives:[360,360], stops:[360], wait:120, meters:2400, minutes:20,
    fare:[1000,1500,800,3300] }
];
module.exports = {fixture,samples};
