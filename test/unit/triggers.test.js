const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { readSettings } = require('../../extension/lib/settings.js');
const { MSG } = require('../../extension/lib/protocol.js');
const { createTriggers } = require('../../extension/lib/triggers.js');
const { createDimmer } = require('../../extension/lib/dim.js');

function createEventHub() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatch(type, event) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn(event);
    },
  };
}

function createFakeMessenger() {
  const sent = [];
  const msgListeners = [];
  let onDisconnect;
  return {
    sent,
    alive: true,
    isAlive() { return this.alive; },
    open: (url, pointer) => sent.push({ type: MSG.OPEN, url, pointer }),
    search: (text, pointer) => sent.push({ type: MSG.SEARCH, text, pointer }),
    dragged: (target) => sent.push({ type: MSG.DRAGGED, target }),
    doubleTap: (since) => sent.push({ type: MSG.DOUBLE_TAP, since }),
    hotkey: (action, text) => sent.push({ type: action, text }),
    wake: () => sent.push({ type: MSG.WAKE }),
    menuOpened: (pointer) => sent.push({ type: MSG.MENU_OPENED, pointer }),
    connectUnconfirmed(cb) {
      onDisconnect = cb;
      return { disconnect() { onDisconnect = undefined; } };
    },
    disconnectPort() { onDisconnect?.(); },
    onMessage(fn) { msgListeners.push(fn); },
    receive(message, sender = {}) {
      let response;
      for (const fn of msgListeners) fn(message, sender, (r) => { response = r; });
      return response;
    },
  };
}

test('OPEN-1, SITE-1: modifier+click opens target and dims ahead unless site is blocked', () => {
  const win = createEventHub();
  const messenger = createFakeMessenger();
  let settings = readSettings({});
  let dimmed = 0;
  const dom = {
    originsHere: () => ['https://example.com'],
    pathOf: () => ['link'],
    linkIn: () => null,
    targetUrl: () => 'https://target.test/',
    isOutsideLink: () => true,
    selectedText: () => '',
  };

  createTriggers({ win, doc: {}, dom, messenger, getSettings: () => settings, getState: () => ({ isPinnedTab: false }), dimAhead: () => { dimmed++; } });

  let prevented = false;
  let stopped = false;
  win.dispatch('click', {
    isTrusted: true,
    shiftKey: true,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    detail: 1,
    screenX: 120,
    screenY: 240,
    preventDefault: () => { prevented = true; },
    stopImmediatePropagation: () => { stopped = true; },
  });
  assert.equal(prevented, true);
  assert.equal(stopped, true);
  assert.equal(dimmed, 1);
  assert.deepEqual(messenger.sent, [{ type: MSG.OPEN, url: 'https://target.test/', pointer: { x: 120, y: 240 } }]);

  // Blocked site suppresses modifier+click.
  settings = readSettings({ blockedSites: ['example.com'] });
  messenger.sent.length = 0;
  win.dispatch('click', {
    isTrusted: true,
    shiftKey: true,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    detail: 1,
    screenX: 10,
    screenY: 20,
    preventDefault: () => {},
    stopImmediatePropagation: () => {},
  });
  assert.deepEqual(messenger.sent, []);
});

test('KEY-1, POS-1: hotkeys, wake, and context menu pointer work cleanly through triggers module', () => {
  const win = createEventHub();
  const messenger = createFakeMessenger();
  const settings = readSettings({});
  const dom = {
    originsHere: () => ['https://example.com'],
    pathOf: () => [],
    linkIn: () => null,
    targetUrl: () => undefined,
    isOutsideLink: () => false,
    selectedText: () => 'hello world',
  };

  createTriggers({ win, doc: { hasFocus: () => true, activeElement: null }, dom, messenger, getSettings: () => settings, getState: () => ({ isPinnedTab: false }) });

  // Pressing Alt+S triggers hotkeySearch with selected text.
  win.dispatch('keydown', {
    isTrusted: true,
    isComposing: false,
    repeat: false,
    key: 's',
    code: 'KeyS',
    altKey: true,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    getModifierState: () => false,
    composedPath: () => [{ matches: () => false }],
    preventDefault: () => {},
    stopImmediatePropagation: () => {},
  });
  assert.deepEqual(messenger.sent, [{ type: MSG.HOTKEY_SEARCH, text: 'hello world' }]);

  // Context menu records pointer and answers MENU_POINTER_QUERY.
  win.dispatch('contextmenu', { isTrusted: true, button: 2, screenX: 44, screenY: 55 });
  assert.deepEqual(messenger.sent.at(-1), { type: MSG.MENU_OPENED, pointer: { x: 44, y: 55 } });
  assert.deepEqual(messenger.receive({ type: MSG.MENU_POINTER_QUERY }), { x: 44, y: 55 });
});

test('ACT-4: dimmer dims ahead on click, clears on port disconnect, and toggles visibility on focus/blur', () => {
  const win = createEventHub();
  win.top = win;
  const messenger = createFakeMessenger();
  const settings = readSettings({ dim: true, dimAmount: 35 });

  let currentCover = null;
  const doc = {
    documentElement: { append(el) { el.isConnected = true; currentCover = el; } },
    createElement() {
      const styles = new Map();
      const el = {
        isConnected: false,
        popover: '',
        style: { setProperty(k, v) { styles.set(k, v); }, get: (k) => styles.get(k) },
        showPopover() {},
        remove() { el.isConnected = false; if (currentCover === el) currentCover = null; },
      };
      return el;
    },
  };

  const dimmer = createDimmer({ win, doc, messenger, getSettings: () => settings });
  dimmer.dimAhead();
  assert.ok(currentCover?.isConnected);
  assert.equal(currentCover.style.get('background'), 'rgb(0 0 0 / 35%)');

  win.dispatch('focus', { isTrusted: true });
  assert.equal(currentCover.style.get('display'), 'none');
  win.dispatch('blur', { isTrusted: true });
  assert.equal(currentCover.style.get('display'), 'block');

  messenger.disconnectPort();
  assert.equal(currentCover, null);
});

test('OPEN-1: no-page.html loads triggers.js so keydown never throws ReferenceError', () => {
  const html = fs.readFileSync(path.join(__dirname, '../../extension/no-page.html'), 'utf8');
  const scripts = [...html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(scripts.includes('lib/protocol.js'));
  assert.ok(scripts.includes('lib/triggers.js'));
  assert.ok(scripts.includes('lib/in-popup.js'));
  assert.ok(scripts.includes('content.js'));
  for (const script of scripts) {
    assert.ok(fs.existsSync(path.join(__dirname, '../../extension', script)), `Missing script ${script}`);
  }
});
