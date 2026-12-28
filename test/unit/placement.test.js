const { test } = require('node:test');
const assert = require('node:assert/strict');
const { displayOf, halfOf, isResize, moveInside, place } = require('../../extension/lib/placement.js');

const primary = { bounds: { left: 0, top: 0, width: 1920, height: 1080 }, workArea: { left: 0, top: 0, width: 1920, height: 1040 } };
const leftOfPrimary = { bounds: { left: -1600, top: -200, width: 1600, height: 900 }, workArea: { left: -1600, top: -200, width: 1600, height: 860 } };
const small = { width: 400, height: 300 };

test('POS-1: a display left of the primary has negative coordinates', () => {
  assert.deepEqual(place(leftOfPrimary.workArea, { width: 800, height: 600 }, 'centre'), { left: -1200, top: -70, width: 800, height: 600 });
  assert.deepEqual(place(leftOfPrimary.workArea, small, 'top-left'), { left: -1600, top: -200, ...small });
  assert.deepEqual(place(leftOfPrimary.workArea, small, 'bottom-right'), { left: -400, top: 360, ...small });
  assert.deepEqual(place(leftOfPrimary.workArea, small, 'pointer', { x: -1000, y: 100 }), { left: -990, top: 100, ...small });
});

test('POS-1: a popup larger than the work area is shrunk to fit', () => {
  const workArea = { left: 0, top: 0, width: 800, height: 600 };
  assert.deepEqual(place(workArea, { width: 900, height: 900 }, 'centre'), workArea);
  assert.deepEqual(place(workArea, { width: 900, height: 900 }, 'pointer', { x: 400, y: 300 }), workArea);
});

test('POS-1: the display of a window is the one that holds its centre', () => {
  const displays = [primary, leftOfPrimary];
  assert.equal(displayOf(displays, { left: -1500, top: 0, width: 1000, height: 600 }), leftOfPrimary);
  assert.equal(displayOf(displays, { left: -100, top: 0, width: 1000, height: 600 }), primary);
  assert.equal(displayOf(displays, { left: 9000, top: 9000, width: 10, height: 10 }), primary);
});

test('POS-1: a popup can sit at each edge and corner', () => {
  const expected = {
    top: [760, 0], bottom: [760, 740], left: [0, 370], right: [1520, 370],
    'top-left': [0, 0], 'top-right': [1520, 0], 'bottom-left': [0, 740], 'bottom-right': [1520, 740],
  };
  for (const [position, [left, top]] of Object.entries(expected)) {
    assert.deepEqual(place(primary.workArea, small, position, { x: 5, y: 5 }), { left, top, ...small }, position);
  }
});

test('POS-1: without a pointer position the popup is centred', () => {
  assert.deepEqual(place(primary.workArea, small, 'pointer'), { left: 760, top: 370, ...small });
});

test('POS-1: near the pointer is beside it, on whichever side has room', () => {
  const cases = [
    ['right', { x: 500, y: 200 }, small, [510, 200]],
    ['left', { x: 1800, y: 200 }, small, [1390, 200]],
    ['right, moved up to fit', { x: 500, y: 1000 }, small, [510, 740]],
    ['below', { x: 960, y: 200 }, { width: 1000, height: 500 }, [920, 210]],
    ['above', { x: 960, y: 800 }, { width: 1000, height: 500 }, [920, 290]],
  ];
  for (const [name, pointer, size, [left, top]] of cases) {
    assert.deepEqual(place(primary.workArea, size, 'pointer', pointer), { left, top, ...size }, name);
  }
});

test('POS-1: near the pointer stays in the work area and off the pointer wherever there is room', () => {
  for (const { bounds, workArea } of [primary, leftOfPrimary, { bounds: primary.bounds, workArea: { left: 60, top: 40, width: 1860, height: 1040 } }]) {
    for (const size of [small, { width: 900, height: 900 }, { width: 1200, height: 400 }, { width: 5000, height: 5000 }]) {
      for (let x = bounds.left; x < bounds.left + bounds.width; x += 45) {
        for (let y = bounds.top; y < bounds.top + bounds.height; y += 45) {
          const popup = place(workArea, size, 'pointer', { x, y });
          const right = popup.left + popup.width;
          const bottom = popup.top + popup.height;
          const at = JSON.stringify({ x, y, popup });
          assert.ok(popup.left >= workArea.left && popup.top >= workArea.top
            && right <= workArea.left + workArea.width && bottom <= workArea.top + workArea.height, at);
          const room = Math.max(x - workArea.left, workArea.left + workArea.width - x) > popup.width
            || Math.max(y - workArea.top, workArea.top + workArea.height - y) > popup.height;
          const covers = x >= popup.left && x < right && y >= popup.top && y < bottom;
          assert.ok(!room || !covers, at);
        }
      }
    }
  }
});

test('POS-2: only a new size of a normal window is a resize', () => {
  const { workArea } = primary;
  const before = { width: 900, height: 900 };
  const window = { left: 100, top: 50, width: 700, height: 500, state: 'normal' };
  assert.equal(isResize(before, window, workArea), true);
  assert.equal(isResize(before, { ...window, ...before }, workArea), false, 'moved');
  assert.equal(isResize(before, { ...window, state: 'maximized' }, workArea), false);
  assert.equal(isResize(before, { ...window, state: 'minimized' }, workArea), false);
  assert.equal(isResize(before, { ...window, state: 'fullscreen' }, workArea), false);
});

test('POS-2: snapping to the full height is not a resize, unless the popup already had it', () => {
  const { workArea } = primary;
  // On Windows a snapped window reaches past the work area by its invisible borders.
  for (const height of [1040, 1047]) {
    assert.equal(isResize({ width: 900, height: 900 }, { width: 960, height, state: 'normal' }, workArea), false);
  }
  assert.equal(isResize({ width: 900, height: 1040 }, { width: 700, height: 1040, state: 'normal' }, workArea), true);
});

test('POS-2: a size that a scaled display reports 1 px off is not a resize', () => {
  const { workArea } = primary;
  assert.equal(isResize({ width: 390, height: 844 }, { width: 391, height: 843, state: 'normal' }, workArea), false);
  assert.equal(isResize({ width: 390, height: 844 }, { width: 392, height: 844, state: 'normal' }, workArea), true);
});

test('ACT-5: half screen is the half that the popup is in, and the right one for a popup in the middle', () => {
  const { workArea } = leftOfPrimary;
  const half = { top: -200, width: 800, height: 860 };
  assert.deepEqual(halfOf(workArea, { left: -1500, width: 400 }), { left: -1600, ...half });
  assert.deepEqual(halfOf(workArea, { left: -600, width: 400 }), { left: -800, ...half });
  assert.deepEqual(halfOf(workArea, { left: -1000, width: 400 }), { left: -800, ...half });
  // A width that is odd leaves nothing outside.
  assert.deepEqual(halfOf({ left: 0, top: 0, width: 1367, height: 768 }, { left: 900, width: 400 }), { left: 684, top: 0, width: 683, height: 768 });
});

test('ACT-3, POS-1: a remembered place is moved inside the work area, and shrunk if it is larger', () => {
  const cases = [
    ['inside', { left: -1500, top: -100, ...small }, { left: -1500, top: -100, ...small }],
    ['past the top left', { left: -1700, top: -300, ...small }, { left: -1600, top: -200, ...small }],
    ['past the bottom right', { left: 3000, top: 2000, ...small }, { left: -400, top: 360, ...small }],
    ['larger', { left: 100, top: 100, width: 5000, height: 4000 }, leftOfPrimary.workArea],
  ];
  for (const [name, before, after] of cases) assert.deepEqual(moveInside(leftOfPrimary.workArea, before), after, name);
});
