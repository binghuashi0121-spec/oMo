const { SIM_ID, simulationEnabled } = require('./stagingSimulation');
const { getTrustedCloudBaseIdentity } = require('./cloudbaseIdentity');

const single = result => Array.isArray(result?.data) ? result.data[0] : result?.data;

// Overlay simulation mutations without replacing the deployed real-vehicle handlers.
function registerStagingTripRoutes(app, deps, registerSimulationRoutes) {
  registerSimulationRoutes({
    get() {},
    post(path, handler) {
      app.post(path, async (req, res, next) => {
        if (!simulationEnabled() || !getTrustedCloudBaseIdentity(req)) return next();
        try {
          if (path.endsWith('/trip/unlock')) {
            return String(req.body?.ugvID || req.body?.vehicleId || '') === SIM_ID ? handler(req, res) : next();
          }
          let tripId = req.body?.tripId;
          if (!tripId && req.body?.runtimeId) {
            tripId = single(await deps.db.collection('trip_runtime').doc(req.body.runtimeId).get())?.tripId;
          }
          const trip = tripId ? single(await deps.db.collection('trips').doc(tripId).get()) : null;
          if (trip?.simulation === true && (trip.ugvID || trip.vehicleId) === SIM_ID) return handler(req, res);
          return next();
        } catch {
          return res.status(503).json({ code: 'SIMULATION_UNAVAILABLE', msg: '订单查询暂不可用，请重试', data: null, requestId: req.requestId });
        }
      });
    }
  }, deps);
}

module.exports = { registerStagingTripRoutes };
