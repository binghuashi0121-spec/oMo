const SIMULATION_VEHICLE_ID = 'OMO_SIM_0001';
const PHASE_ONE_SIMULATION_VEHICLE_ID = 'OMO_SIM_PHASE1_0001';
const OUMOU_ENV = 'omo-new-staging-d8fzvpuu8a129872';

function isOumouPreview(app) {
  return app?.globalData?.cloudEnvId === OUMOU_ENV && ['develop', 'trial'].includes(app.globalData.envVersion);
}

function canUseSimulation(app) {
  const data = app?.globalData;
  return (data?.cloudEnvId === 'omo-platform-staging-d5a30d0fd8f' && ['develop', 'trial'].includes(data.envVersion)) ||
    (isOumouPreview(app) && data.phaseOneDbVerified === true);
}

function simulationVehicleId(app) {
  return isOumouPreview(app) ? PHASE_ONE_SIMULATION_VEHICLE_ID : SIMULATION_VEHICLE_ID;
}

function isReservedSimulationVehicleId(ugvID) {
  return ugvID === SIMULATION_VEHICLE_ID || ugvID === PHASE_ONE_SIMULATION_VEHICLE_ID;
}

function isSimulationVehicle(ugvID, app = typeof getApp === 'function' ? getApp() : null) {
  return ugvID === simulationVehicleId(app) && canUseSimulation(app);
}

function simulationPickup(raw, app = typeof getApp === 'function' ? getApp() : null) {
  const vehicle = raw?.data || raw;
  const pickup = vehicle?.simulationPickup;
  if (vehicle?.simulation !== true || vehicle.ugvID !== simulationVehicleId(app) || !pickup) return null;
  for (const key of ['gcj02', 'wgs84']) {
    const point = pickup[key];
    if (!point || !Number.isFinite(point.latitude) || !Number.isFinite(point.longitude) || Math.abs(point.latitude) > 90 || Math.abs(point.longitude) > 180) return null;
  }
  return pickup;
}

module.exports = { isOumouPreview, canUseSimulation, simulationVehicleId, isReservedSimulationVehicleId, isSimulationVehicle, simulationPickup };
