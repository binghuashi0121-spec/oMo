const test = require('node:test');
const assert = require('node:assert/strict');
const { computeNavigationLayout, readNavigationLayout, withNavigationLayout } = require('../utils/navigationLayout');

test('capsule geometry and missing/invalid measurements use consistent safe spacing', () => {
  assert.equal(computeNavigationLayout({ statusBarHeight: 47 }, { top: 51, bottom: 83, width: 87, height: 32 }).omoNavigationTop, 85);
  assert.equal(computeNavigationLayout({ statusBarHeight: 47 }).omoNavigationTop, 93);
  for (const capsule of [{ top: 0, bottom: 0, width: 0, height: 0 }, { top: 51, bottom: 900, width: 87, height: 32 }, { top: 51, bottom: NaN, width: 87, height: 32 }]) {
    assert.equal(computeNavigationLayout({ statusBarHeight: 47 }, capsule).omoNavigationTop, 93);
  }
  assert.equal(computeNavigationLayout().omoNavigationTop, 66);
  assert.equal(readNavigationLayout({ getWindowInfo() { throw Error('unavailable'); }, getMenuButtonBoundingClientRect() { throw Error('unavailable'); } }).omoNavigationTop, 66);
  assert.equal(readNavigationLayout({ getSystemInfoSync() { return { statusBarHeight: 24 }; } }).omoNavigationTop, 70);
});

test('load and resize preserve business context, arguments, return values and data', async () => {
  let bottom = 83;
  let loadCalls = 0;
  const result = Promise.resolve('original result');
  const options = { tripId: 'isolated' };
  const original = { data: { trip: 'keep' }, onLoad(received) {
    assert.equal(this.data.trip, 'keep'); assert.equal(received, options); loadCalls++; return result;
  }, onResize(event) { this.lastResize = event; return 'resized'; } };
  const definition = withNavigationLayout(original, {
    getWindowInfo() { return { statusBarHeight: 47 }; },
    getMenuButtonBoundingClientRect() { return { top: 51, bottom, width: 87, height: bottom - 51 }; }
  });
  const page = { ...definition, data: { ...definition.data }, setData(update) { Object.assign(this.data, update); } };
  assert.equal(page.onLoad(options), result);
  assert.equal(page.data.omoNavigationTop, 85);
  bottom = 87;
  const event = { size: { windowWidth: 430 } };
  assert.equal(page.onResize(event), 'resized');
  assert.equal(page.lastResize, event);
  assert.equal(page.data.omoNavigationTop, 89);
  assert.equal(loadCalls, 1);
  assert.deepEqual(original.data, { trip: 'keep' });
  assert.equal(await result, 'original result');
});

test('layout failure cannot swallow or prevent business lifecycle execution', () => {
  let called = false;
  const page = { ...withNavigationLayout({ data: {}, onLoad() { called = true; return 7; } }, {}), setData() { throw Error('view unavailable'); } };
  assert.equal(page.onLoad(), 7);
  assert.equal(called, true);
  const businessError = Error('business error');
  const failing = withNavigationLayout({ data: {}, onLoad() { throw businessError; } }, {});
  assert.throws(() => failing.onLoad(), error => error === businessError);
});
