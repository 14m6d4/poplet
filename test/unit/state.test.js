const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const { updateStored } = require('../../extension/lib/state.js');

// Behaves like a chrome.storage area: asynchronous, and hands out copies.
function fakeArea(data = {}) {
  return {
    data,
    async get(key) {
      await wait(5);
      return key in data ? { [key]: structuredClone(data[key]) } : {};
    },
    async set(items) {
      await wait(5);
      Object.assign(data, structuredClone(items));
    },
  };
}

test('updates made at the same time are all kept', async () => {
  const area = fakeArea();
  await Promise.all([1, 2, 3].map((id) => updateStored(area, 'popups', {}, (popups) => ({ ...popups, [id]: 'link' }))));
  assert.deepEqual(area.data.popups, { 1: 'link', 2: 'link', 3: 'link' });
});

test('a failed update does not block the next one', async () => {
  const area = fakeArea({ popups: { 1: 'link' } });
  const failed = updateStored(area, 'popups', {}, () => { throw new Error('boom'); });
  const next = updateStored(area, 'popups', {}, (popups) => ({ ...popups, 2: 'page' }));
  await assert.rejects(failed, /boom/);
  await next;
  assert.deepEqual(area.data.popups, { 1: 'link', 2: 'page' });
});
