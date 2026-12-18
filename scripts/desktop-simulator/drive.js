'use strict';

const { createVehicleSimulator } = require('../../omo-mqtt-bridge/vehicleSimulatorCore');
const { distanceMeters, plan, point, alongArc } = require('./routes');

const VEHICLE = 'OMO_SIM_LOCAL_01';
const STEP = 100; // virtual ms
const ACCELERATION = 10 / 9; // m/s², synthetic: 12 km/h to rest in 3 s
const clean = x => Math.round(x * 1e6) / 1e6;
const position = s => point(s.longitude, s.latitude);

class Drive {
  constructor(site) {
    this.site = site;
    this.core = createVehicleSimulator(VEHICLE);
    this.state = { ...this.core.getState(), ...site.points[0], total_metre: 0, odom_metre: 0 };
    this.mode = 'smooth';
    this.speedKph = 12;
    this.target = 0;
    this.trace = [this.position];
    this.route = plan(site, this.position);
  }

  get position() { return position(this.state); }
  get meters() { return clean(this.state.total_metre); }
  get stopped() { return !this.target && !this.state.speed; }
  get speed() { return clean(this.state.speed * 3.6); }

  command(kph) {
    this.target = kph / 3.6;
    if (this.mode === 'instant') this.state.speed = this.target;
  }

  setRoute(mode, target, entry) {
    this.route = plan(this.site, this.position, mode, target, entry);
  }

  // Feed the time integral of the commanded velocity to the standalone core.
  // Keep a trip-wide meter and carry leftover motion across short segments.
  move(meters) {
    let arrived = false;
    while (meters > 1e-10) {
      const next = this.route.remaining[0];
      if (!next) break;
      if (this.leg?.end !== next) {
        this.leg = { start:this.position, end:next, distance:distanceMeters(this.position, next), traveled:0 };
      }
      const leg = this.leg;
      const left = leg.distance-leg.traveled;
      const step = Math.min(left, meters);
      const state = { ...this.state, mode: 2, autoStatus: 2, speed: step / (STEP / 1000) };
      this.core = createVehicleSimulator(VEHICLE, {
        state, lastTickAt: 0, destination: next, plannedDistance: left
      });
      this.core.tick(STEP);
      const moved = this.core.getState();
      leg.traveled += step;
      const finished = left - step <= 1e-9;
      // The bridge snaps its coordinates inside 1 cm. Retain fractional
      // motion here and only snap on the final step of this planned arc.
      const location = finished ? next : alongArc(leg.start,next,leg.traveled/leg.distance);
      Object.assign(this.state, location, { total_metre: finished ? state.total_metre+left : moved.total_metre });
      this.route.distance = Math.max(0, this.route.distance - step);
      meters -= step;
      if (finished) {
        this.route.remaining.shift();
        this.addTrace(true);
        if (!this.route.remaining.length) {
          if (this.route.mode === 'preset') this.setRoute('preset');
          else {
            this.state.speed = this.target = 0;
            this.route.distance = 0;
            arrived = true;
            break;
          }
        }
      }
    }
    this.addTrace(arrived);
    return arrived;
  }

  addTrace(force = false) {
    const d = distanceMeters(this.trace.at(-1), this.position);
    if (d >= 3 || (force && d > 0.00001)) {
      this.trace.push(this.position);
      if (this.trace.length > 3000) this.trace = this.trace.filter((_, i) => i % 2 === 0);
    }
  }

  step() {
    if (this.stopped) return false;
    const dt = STEP / 1000;
    const prev = this.state.speed;
    let speed = this.target;
    if (this.mode === 'smooth') {
      const delta = ACCELERATION * dt;
      // A selected destination is a stop, whereas a preset route repeats.
      if (this.route.mode !== 'preset') {
        const bound = Math.sqrt(Math.max(0, 2 * ACCELERATION * this.route.distance -
          delta * prev + delta * delta / 4)) - delta / 2;
        speed = Math.min(speed, Math.max(0, bound));
      }
      speed = Math.max(prev - delta, Math.min(prev + delta, speed));
      if (speed < 1e-9) speed = 0;
    }
    this.state.speed = speed;
    const meters = (prev + speed) * dt / 2;
    const before=this.state.total_metre;
    const arrived = this.move(meters);
    this.state.electiricQuantity = Math.max(0, this.state.electiricQuantity - (this.state.total_metre-before)/300);
    if (this.stopped) this.addTrace(true);
    return arrived;
  }

  telemetry(at) {
    const packet = createVehicleSimulator(VEHICLE, { state: this.state }).telemetry(at);
    packet.payload.total_metre = this.meters;
    packet.payload.odom_metre = this.meters;
    return packet;
  }
}

module.exports = { Drive, VEHICLE, STEP, clean };
