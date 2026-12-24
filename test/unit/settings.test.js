const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readSettings } = require('../../extension/lib/settings.js');

test('SET-1: an empty store gives the documented defaults', () => {
  const settings = readSettings({});
  assert.equal(settings.modifierClick, true);
  assert.equal(settings.modifier, 'shift');
  assert.equal(settings.autoClose, true);
  assert.equal(settings.keepAudible, true);
  assert.equal(settings.closeOnEsc, true);
});

test('SET-1: stored values win over the defaults', () => {
  const settings = readSettings({ modifierClick: false, modifier: 'alt' });
  assert.equal(settings.modifierClick, false);
  assert.equal(settings.modifier, 'alt');
});

test('SET-1: an invalid value falls back for that setting only', () => {
  const settings = readSettings({ modifierClick: false, modifier: 'hyper' });
  assert.equal(settings.modifierClick, false);
  assert.equal(settings.modifier, 'shift');
  assert.equal(readSettings({ modifierClick: 'yes', modifier: 'ctrl' }).modifierClick, true);
});
