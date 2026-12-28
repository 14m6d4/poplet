const { test } = require('node:test');
const assert = require('node:assert/strict');
const { hotkeyOf, actionOf, startsHotkey, sharedHotkey } = require('../../extension/lib/hotkey.js');
const { readSettings } = require('../../extension/lib/settings.js');

function press(key, code, { ctrl = false, alt = false, shift = false, meta = false, altGraph = false } = {}) {
  return { key, code, ctrlKey: ctrl, altKey: alt, shiftKey: shift, metaKey: meta, getModifierState: (name) => name === 'AltGraph' && altGraph };
}

test('KEY-1: a hotkey is named after its modifiers and its key', () => {
  assert.equal(hotkeyOf(press('p', 'KeyP', { alt: true })), 'Alt+P');
  assert.equal(hotkeyOf(press('P', 'KeyP', { ctrl: true, shift: true })), 'Ctrl+Shift+P');
  assert.equal(hotkeyOf(press('ArrowUp', 'ArrowUp', { meta: true })), 'Meta+ArrowUp');
  assert.equal(hotkeyOf(press('F8', 'F8')), 'F8');
  assert.equal(hotkeyOf(press('F8', 'F8', { shift: true })), 'Shift+F8');
});

test('KEY-1: a hotkey needs Ctrl, Alt or Meta, or is a function key', () => {
  assert.equal(hotkeyOf(press('p', 'KeyP')), undefined);
  assert.equal(hotkeyOf(press('P', 'KeyP', { shift: true })), undefined);
});

test('KEY-1: a modifier on its own is not a hotkey', () => {
  assert.equal(hotkeyOf(press('Alt', 'AltLeft', { alt: true })), undefined);
  assert.equal(hotkeyOf(press('Shift', 'ShiftLeft', { alt: true, shift: true })), undefined);
  assert.equal(hotkeyOf(press('Control', 'ControlLeft', { ctrl: true })), undefined);
  assert.equal(hotkeyOf(press('Meta', 'MetaLeft', { meta: true })), undefined);
});

test('KEY-1: AltGr is never matched, also where Windows reports it as Ctrl and Alt', () => {
  assert.equal(hotkeyOf(press('p', 'KeyP', { alt: true, altGraph: true })), undefined);
  assert.equal(hotkeyOf(press('p', 'KeyP', { ctrl: true, alt: true })), undefined);
  assert.equal(hotkeyOf(press('F8', 'F8', { altGraph: true })), undefined);
});

test('KEY-1: a hotkey follows the letter on the key, and the key itself where that types something else', () => {
  assert.equal(hotkeyOf(press('a', 'KeyQ', { alt: true })), 'Alt+A'); // AZERTY
  assert.equal(hotkeyOf(press('π', 'KeyP', { alt: true })), 'Alt+P'); // macOS, and any layout without Latin letters
  assert.equal(hotkeyOf(press('Dead', 'KeyN', { alt: true })), 'Alt+N');
  assert.equal(hotkeyOf(press('!', 'Digit1', { alt: true, shift: true })), 'Alt+Shift+1');
});

test('KEY-1: an event without a key, as autofill sends, is not a hotkey', () => {
  assert.equal(hotkeyOf({}), undefined);
});

test('KEY-1: every recorded combination is a valid setting', () => {
  for (const event of [press('p', 'KeyP', { ctrl: true, meta: true, shift: true }), press('F12', 'F12', { shift: true }), press(',', 'Comma', { alt: true }), press('1', 'Numpad1', { alt: true, meta: true })]) {
    assert.equal(readSettings({ hotkeyToggle: hotkeyOf(event) }).hotkeyToggle, hotkeyOf(event));
  }
});

test('KEY-1: a pressed hotkey gives the action it is assigned to', () => {
  const settings = { modifier: 'F9', hotkeyToggle: 'Alt+P', hotkeyOther: '' };
  assert.equal(actionOf(settings, 'Alt+P'), 'hotkeyToggle');
  assert.equal(actionOf(settings, 'Alt+O'), undefined);
  assert.equal(actionOf(settings, 'F9'), undefined);
  assert.equal(actionOf(settings, undefined), undefined);
});

test('KEY-1: a key starts a hotkey when it is a modifier of one', () => {
  const settings = { modifier: 'ctrl', hotkeyToggle: 'Alt+Shift+P', hotkeySearch: 'F8', hotkeyPin: '' };
  assert.equal(startsHotkey(settings, 'Alt'), true);
  assert.equal(startsHotkey({ ...settings, hotkeyPin: 'Ctrl+Meta+K' }, 'Meta'), true);
  // Every capital letter begins with Shift, and AltGr is never in a hotkey.
  for (const key of ['Control', 'Meta', 'Shift', 'P', 'F8', 'AltGraph', undefined]) assert.equal(startsHotkey(settings, key), false, key);
});

test('KEY-1, SET-4: a hotkey of two actions is found, and two actions without one share nothing', () => {
  assert.equal(sharedHotkey({ hotkeyPin: 'Alt+K', hotkeySearch: 'Alt+S', hotkeyReopen: 'Alt+K' }), 'Alt+K');
  assert.equal(sharedHotkey({ hotkeyPin: '', hotkeySearch: 'Alt+S', hotkeyReopen: '', modifier: 'Alt+S' }), undefined);
});
