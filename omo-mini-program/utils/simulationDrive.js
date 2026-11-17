const { isSimulationVehicle } = require('./simulationContext');

function createSimulationDrive({ vehicleId, send, changed, failed, app, clock = Date.now, schedule = setTimeout, cancel = clearTimeout }) {
  let running = false;
  let timer;
  let deadline = 0;
  let pending = Promise.resolve();
  let stopping = null;
  const allowed = () => isSimulationVehicle(vehicleId, app);
  const command = (messageType, fields) => send(messageType, { ugvID: vehicleId, ...fields });

  async function stop() {
    if (stopping) return stopping;
    if (!running) return;
    running = false;
    cancel(timer);
    changed(false);
    stopping = (async () => {
      await pending.catch(() => {});
      // Mode 3 also stops motion and is allowed while parking or leaving the trip.
      if (allowed()) await command('ugvSetMode', { mode: 3, speedMode: 1 });
    })();
    try { await stopping; } finally { stopping = null; }
  }

  async function pulse() {
    if (!running) return;
    if (!allowed() || clock() >= deadline) {
      try { await stop(); } catch (error) { failed(error); }
      return;
    }
    pending = command('ugvSetMove', { speed: 1, angle: 0 });
    try {
      await pending;
      if (running) timer = schedule(pulse, 500);
    } catch (error) {
      await stop().catch(() => {});
      failed(error);
    }
  }

  async function start() {
    if (!allowed() || running || stopping) return;
    running = true;
    deadline = clock() + 20000;
    changed(true);
    pending = command('ugvSetMode', { mode: 1, speedMode: 1 });
    try {
      await pending;
      if (running) await pulse();
    } catch (error) {
      await stop().catch(() => {});
      failed(error);
    }
  }

  return { start, stop };
}

module.exports = { createSimulationDrive };
