const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readSettings } = require('../../extension/lib/settings.js');

test('SET-1: an empty store gives the documented defaults', () => {
  const settings = readSettings({});
  assert.equal(settings.modifierClick, true);
  assert.equal(settings.modifier, 'shift');
  assert.equal(settings.position, 'pointer');
  assert.equal(settings.rememberSize, 'site');
  assert.equal(settings.defaultWidth, 900);
  assert.equal(settings.defaultHeight, 900);
  assert.equal(settings.dim, true);
  assert.equal(settings.dimAmount, 20);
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
  for (const value of [null, '640', 640.5, -1, 0]) {
    assert.equal(readSettings({ defaultWidth: value }).defaultWidth, 900, String(value));
  }
  for (const value of [null, '30', -1, 101]) {
    assert.equal(readSettings({ dimAmount: value }).dimAmount, 20, String(value));
  }
});

test('SET-1, OPEN-3, ACT-1, KEY-1: the documented defaults of toggling', () => {
  const { duplicatePage, promoteOnMaximize, hotkeyToggle } = readSettings({});
  assert.deepEqual({ duplicatePage, promoteOnMaximize, hotkeyToggle }, { duplicatePage: false, promoteOnMaximize: true, hotkeyToggle: 'Alt+P' });
});

test('KEY-1: a cleared hotkey stays cleared', () => {
  assert.equal(readSettings({ hotkeyToggle: '' }).hotkeyToggle, '');
});

test('KEY-1, SET-1: a stored value that is not a hotkey falls back to the default', () => {
  for (const value of ['P', 'Shift+P', 'Ctrl+Alt+P', 'alt+p', 'Alt+', 'Alt+P ', null, 5]) {
    assert.equal(readSettings({ hotkeyToggle: value }).hotkeyToggle, 'Alt+P', String(value));
  }
});

test('KEY-1, ACT-2, ACT-3: the documented hotkeys of pin and reopen', () => {
  const { hotkeyPin, hotkeyReopen } = readSettings({});
  assert.deepEqual({ hotkeyPin, hotkeyReopen }, { hotkeyPin: 'Alt+K', hotkeyReopen: 'Alt+Z' });
});
