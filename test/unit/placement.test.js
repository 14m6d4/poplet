const { test } = require('node:test');
const assert = require('node:assert/strict');
const { centreIn, displayOf } = require('../../extension/lib/placement.js');

const primary = { bounds: { left: 0, top: 0, width: 1920, height: 1080 }, workArea: { left: 0, top: 0, width: 1920, height: 1040 } };
const leftOfPrimary = { bounds: { left: -1600, top: -200, width: 1600, height: 900 }, workArea: { left: -1600, top: -200, width: 1600, height: 860 } };

test('POS-1: a popup is centred in the work area', () => {
  assert.deepEqual(centreIn(primary.workArea, { width: 900, height: 900 }), { left: 510, top: 70, width: 900, height: 900 });
});

test('POS-1: a display left of the primary has negative coordinates', () => {
  assert.deepEqual(centreIn(leftOfPrimary.workArea, { width: 800, height: 600 }), { left: -1200, top: -70, width: 800, height: 600 });
});

test('POS-1: a popup larger than the work area is shrunk to fit', () => {
  assert.deepEqual(centreIn({ left: 0, top: 0, width: 800, height: 600 }, { width: 900, height: 900 }), { left: 0, top: 0, width: 800, height: 600 });
});

test('POS-1: the display of a window is the one that holds its centre', () => {
  const displays = [primary, leftOfPrimary];
  assert.equal(displayOf(displays, { left: -1500, top: 0, width: 1000, height: 600 }), leftOfPrimary);
  assert.equal(displayOf(displays, { left: -100, top: 0, width: 1000, height: 600 }), primary);
  assert.equal(displayOf(displays, { left: 9000, top: 9000, width: 10, height: 10 }), primary);
});
