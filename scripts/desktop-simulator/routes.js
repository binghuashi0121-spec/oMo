'use strict';

// The same display coordinates as omo-admin-web/src/api/mock.ts. These local
// GCJ-02 polylines are examples only. No map SDK, routing service or GPS.
const { distanceMeters } = require('../../omo-mqtt-bridge/vehicleSimulatorCore');
const point = (longitude, latitude) => ({ longitude, latitude });
const sites = {
  lake: {
    name: '湖畔示范景区', loop: true,
    points: [[112.9871,28.2012],[112.9878,28.2016],[112.9887,28.2018],[112.9895,28.2015],
      [112.9898,28.2009],[112.9893,28.2003],[112.9884,28.2001],[112.9875,28.2005],[112.9871,28.2012]]
  },
  tianma: {
    name: '天马山景区', loop: false,
    points: [[112.946312,28.171631],[112.946312,28.171441],[112.946324,28.171251],
      [112.946361,28.171061],[112.94641,28.170871],[112.946472,28.170681],[112.946546,28.170491],
      [112.946632,28.170301],[112.946737,28.170111],[112.946884,28.169921],[112.947075,28.169731],
      [112.947137,28.169579]]
  }
};
for (const site of Object.values(sites)) {
  site.points = site.points.map(p => point(...p));
  site.length = length(site.points);
}

function length(points) {
  return points.slice(1).reduce((d, p, i) => d + distanceMeters(points[i], p), 0);
}

// On a sphere, interpolating latitude and longitude at each tick gradually
// changes the length of a diagonal leg. Interpolate the original end vectors
// on the same short arc used by the bridge's haversine distance.
function alongArc(a, b, fraction) {
  if (fraction<=0) return a;
  if (fraction>=1) return b;
  const rad = Math.PI / 180;
  const angle = distanceMeters(a, b) / 6371000;
  if (!angle) return b;
  const u = Math.sin((1-fraction)*angle), v = Math.sin(fraction*angle);
  const ax = u*Math.cos(a.latitude*rad), bx = v*Math.cos(b.latitude*rad);
  const x = ax*Math.cos(a.longitude*rad)+bx*Math.cos(b.longitude*rad);
  const y = ax*Math.sin(a.longitude*rad)+bx*Math.sin(b.longitude*rad);
  const z = u*Math.sin(a.latitude*rad)+v*Math.sin(b.latitude*rad);
  return point(Math.atan2(y,x)/rad, Math.atan2(z,Math.hypot(x,y))/rad);
}

function nearest(site, p) {
  const dxScale = Math.cos(p.latitude * Math.PI / 180);
  let best;
  for (let i = 1; i < site.points.length; i++) {
    const a = site.points[i - 1], b = site.points[i];
    const dx = (b.longitude - a.longitude) * dxScale, dy = b.latitude - a.latitude;
    const t = Math.min(1, Math.max(0, ((p.longitude - a.longitude) * dxScale * dx +
      (p.latitude - a.latitude) * dy) / (dx * dx + dy * dy)));
    const q = point(a.longitude + t * (b.longitude - a.longitude), a.latitude + t * dy);
    const distance = distanceMeters(q, p);
    if (!best || distance < best.distance) best = { point: q, index: i - 1 + t, distance };
  }
  return best;
}

function routePart(site, from, to) {
  if (!site.loop && from.index > to.index) return routePart(site, to, from).reverse();
  const last = site.points.length - 1;
  let end = to.index;
  if (site.loop && end < from.index) end += last;
  const part = [from.point];
  for (let i = Math.floor(from.index) + 1; i < end; i++) part.push(site.points[i % last]);
  return [...part, to.point];
}

// Every route starts at the actual position. Changing a proposal never moves the car.
// On a loop the direction follows the stored points. The open route shuttles.
function plan(site, position, mode = 'preset', target, entry) {
  const recommended = nearest(site, position);
  const start = entry ? nearest(site, entry) : recommended;
  let path;
  if (mode === 'direct') {
    path = [target];
  } else if (mode === 'road') {
    path = routePart(site, start, nearest(site, target));
  } else if (site.loop) {
    path = routePart(site, start, { index: start.index + site.points.length - 1, point: start.point });
  } else {
    const end = site.points.at(-1);
    path = distanceMeters(start.point, end) < 0.01
      ? [...site.points].reverse()
      : routePart(site, start, { point: end, index: site.points.length - 1 });
  }
  const points = [position];
  for (const p of path) {
    const meters = distanceMeters(points.at(-1), p);
    if (meters < 0.00001) continue;
    // Each segment stays within the 1 km per-leg limit of the existing core.
    const origin = points.at(-1), count = Math.ceil(meters / 900);
    for (let i = 1; i < count; i++) points.push(alongArc(origin,p,i/count));
    points.push(p);
  }
  return {
    mode, recommended: recommended.point, entry: mode === 'direct' ? null : start.point,
    destination: points.at(-1), remaining: points.slice(1), distance: length(points)
  };
}

module.exports = { sites, length, nearest, plan, point, distanceMeters, alongArc };
