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

test('SET-1: whichever setting is invalid, only that one falls back', () => {
  const stored = {
    modifierClick: false, modifier: 'alt', drag: true, doubleTap: true, longPress: true, longPressMs: 900,
    blockedSites: ['a.test'], duplicatePage: true, promoteOnMaximize: false,
    hotkeyToggle: 'Ctrl+1', hotkeySearch: 'Ctrl+2', hotkeyPin: 'F2', hotkeyReopen: '',
    engines: [{ name: 'A', url: 'https://a.test/%s' }], contextMenu: false, toolbarIcon: 'page',
    position: 'centre', rememberSize: 'one', defaultWidth: 640, defaultHeight: 480,
    dim: false, dimAmount: 50, autoClose: false, keepAudible: false, closeOnEsc: false,
  };
  assert.deepEqual(readSettings(stored), stored);
  const defaults = readSettings({});
  for (const name of Object.keys(defaults)) {
    assert.deepEqual(readSettings({ ...stored, [name]: { not: 'valid' } }), { ...stored, [name]: defaults[name] }, name);
  }
});

test('SET-1, OPEN-3, ACT-1, KEY-1: the documented defaults of toggling', () => {
  const { duplicatePage, promoteOnMaximize, hotkeyToggle } = readSettings({});
  assert.deepEqual({ duplicatePage, promoteOnMaximize, hotkeyToggle }, { duplicatePage: false, promoteOnMaximize: true, hotkeyToggle: 'Alt+P' });
});

const defaultEngines = [
  { name: 'Google', url: 'https://www.google.com/search?q=%s' },
  { name: 'Google Translate', url: 'https://translate.google.com/?sl=auto&text=%s&op=translate' },
];

test('SET-1, ENG-1, OPEN-1, KEY-1: the documented defaults of searching, the context menu and the toolbar icon', () => {
  const { engines, hotkeySearch, contextMenu, toolbarIcon } = readSettings({});
  assert.deepEqual({ engines, hotkeySearch, contextMenu, toolbarIcon },
    { engines: defaultEngines, hotkeySearch: 'Alt+S', contextMenu: true, toolbarIcon: 'options' });
});

test('SET-1, ENG-1: a list of engines is used as stored, in its order, also an empty one', () => {
  const engines = [{ name: 'B', url: 'https://b.test/%s' }, { name: 'A', url: 'http://a.test/?q=%s' }];
  assert.deepEqual(readSettings({ engines }).engines, engines);
  assert.deepEqual(readSettings({ engines: [] }).engines, []);
});

test('SET-1, ENG-1: one bad engine makes the list fall back, and no other setting', () => {
  const good = { name: 'A', url: 'https://a.test/%s' };
  const bad = [null, 'A', {}, { name: '', url: good.url }, { name: 'A', url: 'https://a.test/' }, { name: 'A', url: 'file:///%s' }];
  for (const engines of [...bad.map((engine) => [good, engine]), 'A', { 0: good }, null]) {
    const settings = readSettings({ engines, toolbarIcon: 'search' });
    assert.deepEqual(settings.engines, defaultEngines, JSON.stringify(engines));
    assert.equal(settings.toolbarIcon, 'search');
  }
  assert.equal(readSettings({ toolbarIcon: 'popup' }).toolbarIcon, 'options');
});

test('SET-1, OPEN-1: drag, double-tap and long press are off by default, and a long press takes 600 ms', () => {
  const { drag, doubleTap, longPress, longPressMs } = readSettings({});
  assert.deepEqual({ drag, doubleTap, longPress, longPressMs }, { drag: false, doubleTap: false, longPress: false, longPressMs: 600 });
  // A normal click would be a long press, or the timer of the browser would run out at once.
  for (const value of [0, 199, 5001, '700', null]) assert.equal(readSettings({ longPressMs: value }).longPressMs, 600, String(value));
  assert.equal(readSettings({ longPressMs: 1000 }).longPressMs, 1000);
});

test('SET-1, SITE-1: no site is blocked by default, and a list with anything but hostnames falls back', () => {
  assert.deepEqual(readSettings({}).blockedSites, []);
  assert.deepEqual(readSettings({ blockedSites: ['b.test', 'a.test'] }).blockedSites, ['b.test', 'a.test']);
  for (const blockedSites of [['a.test', 'https://b.test/'], ['A.test'], [5], 'a.test', null]) {
    assert.deepEqual(readSettings({ blockedSites }).blockedSites, [], JSON.stringify(blockedSites));
  }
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
