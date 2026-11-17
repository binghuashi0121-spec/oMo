const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

async function display(billing) {
  let definition;
  const calls = [];
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../pages/mingxi/mingxi.js'), 'utf8'), {
    Page(value) { definition = value; },
    require(name) {
      if (name.endsWith('navigationLayout')) return { withNavigationLayout: value => value };
      if (name.endsWith('refundDisplay')) return { refundDisplay: () => ({ real: false, transactionId: '—', label: '退款处理中' }) };
      if (name.endsWith('bridgeApi')) return {
        isBridgeSuccess: () => true,
        async callBridge(request) {
          calls.push(request);
          return { data: { billing, trip: { tripId: 'isolated', startTime: '2026-11-17T10:00:00Z', endTime: '2026-11-17T10:18:00Z', parkingDurationSeconds: 180, status: 'completed' } } };
        }
      };
      throw Error(name);
    },
    wx: { showToast() { throw Error('unexpected toast'); } }
  });
  const page = { ...definition, data: {}, setData(value) { Object.assign(this.data, value); } };
  await page.fetchTripDetails('isolated');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/trip/detail');
  assert.equal(calls[0].method, 'GET');
  assert.equal(page.data.trip.formattedDuration, '18分钟'); // Parking is not subtracted.
  return page.data.trip;
}

test('billing display preserves signed adjustments and authoritative receivable', async () => {
  for (const [cents, expected] of [[-200, '-2.00元'], [0, '0.00元'], [200, '+2.00元']]) {
    const trip = await display({ originalAmountCents: 1200, adjustmentAmountCents: cents, effectiveAmountCents: 987 });
    assert.equal(trip.originalCostText, '12.00元');
    assert.equal(trip.adjustmentText, expected);
    assert.equal(trip.effectiveCostText, '9.87元'); // Never locally derive this amount.
    assert.equal(trip.refundTimeText, '退款处理中');
  }
});

test('missing or invalid billing stays unknown instead of becoming zero', async () => {
  for (const billing of [undefined, {}, { originalAmountCents: null, adjustmentAmountCents: '200', effectiveAmountCents: 9.5 }]) {
    const trip = await display(billing);
    assert.equal(trip.originalCostText, '—');
    assert.equal(trip.adjustmentText, '—');
    assert.equal(trip.effectiveCostText, '—');
  }
});
