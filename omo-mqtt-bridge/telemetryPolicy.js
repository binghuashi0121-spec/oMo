function speedToKph(speed, unit) {
  if (typeof speed !== 'number' || !Number.isFinite(speed)) return null;
  if (unit === 'mps') return speed * 3.6;
  if (unit === 'kph') return speed;
  return null;
}

function acceptSampleTimestamp(value, previous = 0, now = Date.now()) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return false;
  const timestamp = Number(value);
  return Number.isFinite(timestamp) && timestamp > 0 && timestamp <= now + 5000 && timestamp > Number(previous || 0);
}

module.exports = { speedToKph, acceptSampleTimestamp };
