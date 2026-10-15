function isSimulationVehicle(ugvID, app = typeof getApp === 'function' ? getApp() : null) {
  return ugvID === 'OMO_SIM_0001' &&
    app?.globalData?.cloudEnvId === 'omo-platform-staging-d5a30d0fd8f' &&
    ['develop', 'trial'].includes(app?.globalData?.envVersion);
}

function simulationPickup(raw) {
  const vehicle = raw?.data || raw;
  const pickup = vehicle?.simulationPickup;
  if (vehicle?.simulation !== true || vehicle.ugvID !== 'OMO_SIM_0001' || !pickup) return null;
  for (const key of ['gcj02', 'wgs84']) {
    const point = pickup[key];
    if (!point || !Number.isFinite(point.latitude) || !Number.isFinite(point.longitude) || Math.abs(point.latitude) > 90 || Math.abs(point.longitude) > 180) return null;
  }
  return pickup;
}

module.exports = { isSimulationVehicle, simulationPickup };
