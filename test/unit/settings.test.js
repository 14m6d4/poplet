const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseSettings, readSettings } = require('../../extension/lib/settings.js');

test('SET-1: an empty store gives the documented defaults', () => {
  const settings = readSettings({});
  assert.equal(settings.modifierClick, true);
  assert.equal(settings.modifier, 'shift');
  assert.equal(settings.position, 'centre');
  assert.equal(settings.rememberSize, 'site');
  assert.equal(settings.defaultWidth, 1200);
  assert.equal(settings.defaultHeight, 900);
  assert.equal(settings.dim, true);
  assert.equal(settings.dimAmount, 20);
  assert.equal(settings.autoClose, true);
  assert.equal(settings.keepAudible, true);
  assert.equal(settings.closeOnEsc, true);
});

test('SET-1: an invalid value falls back to the default', () => {
  assert.equal(readSettings({ modifier: 'hyper' }).modifier, 'shift');
  for (const value of [null, '640', 640.5, -1, 0]) {
    assert.equal(readSettings({ defaultWidth: value }).defaultWidth, 1200, String(value));
  }
  for (const value of [null, '30', -1, 101]) {
    assert.equal(readSettings({ dimAmount: value }).dimAmount, 20, String(value));
  }
});

test('SET-1: whichever setting is invalid, only that one falls back', () => {
  const stored = {
    modifierClick: false, modifier: 'alt', drag: false, dragDistance: 80, doubleTap: true, longPress: true, longPressMs: 900, pinnedTabLinks: true,
    blockedSites: ['a.test'], stripTracking: true, duplicatePage: true, promoteOnMaximize: false,
    hotkeyToggle: 'Ctrl+1', hotkeySearch: 'Ctrl+2', hotkeyPin: 'F2', hotkeyReopen: '',
    engines: [{ name: 'A', url: 'https://a.test/%s' }], contextMenu: false, incognitoItem: true, toolbarIcon: 'page',
    position: 'pointer', rememberSize: 'one', defaultWidth: 640, defaultHeight: 480,
    dim: false, dimAmount: 50, autoClose: false, keepAudible: false, closeOnEsc: false,
  };
  assert.deepEqual(readSettings(stored), stored);
  const defaults = readSettings({});
  for (const name of Object.keys(defaults)) {
    assert.deepEqual(readSettings({ ...stored, [name]: { not: 'valid' } }), { ...stored, [name]: defaults[name] }, name);
  }
});

test('SET-1, OPEN-3, ACT-1: the documented defaults of toggling', () => {
  const { duplicatePage, promoteOnMaximize } = readSettings({});
  assert.deepEqual({ duplicatePage, promoteOnMaximize }, { duplicatePage: false, promoteOnMaximize: true });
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
});

test('SET-1, OPEN-1: drag is on by default, double-tap and long press are off, and a long press takes 600 ms', () => {
  const { drag, doubleTap, longPress, longPressMs } = readSettings({});
  assert.deepEqual({ drag, doubleTap, longPress, longPressMs }, { drag: true, doubleTap: false, longPress: false, longPressMs: 600 });
  // A normal click would be a long press, or the timer of the browser would run out at once.
  for (const value of [0, 199, 5001, '700', null]) assert.equal(readSettings({ longPressMs: value }).longPressMs, 600, String(value));
  assert.equal(readSettings({ longPressMs: 1000 }).longPressMs, 1000);
});

test('SET-1, OPEN-1: a drag needs 50 px by default, and 10 to 500 px can be set', () => {
  for (const value of [undefined, null, '80', 9, 501, 20.5]) assert.equal(readSettings({ dragDistance: value }).dragDistance, 50, String(value));
  for (const value of [10, 500]) assert.equal(readSettings({ dragDistance: value }).dragDistance, value);
});

test('SET-1, SITE-1: no site is blocked by default, and a list with anything but hostnames falls back', () => {
  assert.deepEqual(readSettings({}).blockedSites, []);
  assert.deepEqual(readSettings({ blockedSites: ['b.test', 'a.test'] }).blockedSites, ['b.test', 'a.test']);
  for (const blockedSites of [['a.test', 'https://b.test/'], ['A.test'], [5], 'a.test', null]) {
    assert.deepEqual(readSettings({ blockedSites }).blockedSites, [], JSON.stringify(blockedSites));
  }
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

test('SET-4: an exported file gives the same settings back', () => {
  const settings = { ...readSettings({}), dim: false, engines: [], blockedSites: ['a.test'], hotkeyPin: '' };
  assert.deepEqual(parseSettings(JSON.stringify(settings)), { values: settings, invalid: [] });
});

test('SET-4: a file gives only settings with a valid value, and the names of the others it has', () => {
  const text = JSON.stringify({ dim: false, dimAmount: 101, modifier: 'hyper', siteSizes: {}, unknown: 1 });
  assert.deepEqual(parseSettings(text), { values: { dim: false }, invalid: ['modifier', 'dimAmount'] });
});

test('SET-4: other files are not settings', () => {
  for (const text of ['', 'dim', '{"dim": false', 'null', '5', '"dim"', '[]', '{}', '{"unknown": 1}']) assert.equal(parseSettings(text), undefined, text);
});
