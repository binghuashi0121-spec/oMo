// Mini-program, Bridge Docker image and cloud function have separate package roots.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'omo-mini-program/utils/tripPricing.js'));
for (const relative of ['omo-mqtt-bridge/tripPricing.js', 'omo-mini-program/cloudfunctions/endTrip/tripPricing.js']) {
  const destination = path.join(root, relative);
  if (!fs.existsSync(destination) || !fs.readFileSync(destination).equals(source)) fs.writeFileSync(destination, source);
  console.log(`Pricing synchronized: ${relative}`);
}
