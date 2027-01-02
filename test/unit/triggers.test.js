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

test('OPEN-1: long press drops press state on cancel and swallows post-fire dragstart and click', () => {
  const win = createEventHub();
  win.SVGElement = class SVGElement {};
  const messenger = createFakeMessenger();
  const settings = readSettings({ longPress: true, longPressMs: 400, drag: true });
  const dom = {
    originsHere: () => ['https://example.com'],
    pathOf: () => ['link'],
    linkIn: () => null,
    targetUrl: () => 'https://target.test/',
    isOutsideLink: () => true,
    selectedText: () => '',
  };

  let nextId = 1;
  const timers = new Map();
  let cleared = 0;
  const clock = {
    setTimeout(fn) {
      const id = nextId++;
      timers.set(id, fn);
      return id;
    },
    clearTimeout(id) {
      cleared++;
      timers.delete(id);
    },
  };

  createTriggers({ win, doc: {}, dom, messenger, getSettings: () => settings, getState: () => ({ isPinnedTab: false }), clock });

  // Cancel by moving past PRESS_SLOP: subsequent pointermove/scroll should not call clearTimeout again.
  win.dispatch('pointerdown', { isTrusted: true, button: 0, pointerType: 'mouse', shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, screenX: 10, screenY: 10 });
  win.dispatch('pointermove', { buttons: 1, screenX: 30, screenY: 10 });
  assert.equal(cleared, 1);
  win.dispatch('pointermove', { buttons: 1, screenX: 60, screenY: 10 });
  win.dispatch('scroll', { target: 'link' });
  assert.equal(cleared, 1);
  assert.equal(timers.size, 0);

  // Fire a long press: swallows dragstart and trusted mouse click, then returns to idle.
  win.dispatch('pointerdown', { isTrusted: true, button: 0, pointerType: 'mouse', shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, screenX: 10, screenY: 10 });
  const [fire] = timers.values();
  fire();
  assert.deepEqual(messenger.sent, [{ type: MSG.OPEN, url: 'https://target.test/', pointer: { x: 10, y: 10 } }]);

  let dragPrevented = false;
  win.dispatch('dragstart', {
    isTrusted: true,
    dataTransfer: { types: [], setData() {} },
    preventDefault: () => { dragPrevented = true; },
    stopImmediatePropagation: () => {},
  });
  assert.equal(dragPrevented, true);

  let clickPrevented = false;
  win.dispatch('click', {
    isTrusted: true,
    detail: 1,
    preventDefault: () => { clickPrevented = true; },
    stopImmediatePropagation: () => {},
  });
  assert.equal(clickPrevented, true);

  // Subsequent click is no longer swallowed.
  let secondPrevented = false;
  win.dispatch('click', {
    isTrusted: true,
    detail: 1,
    preventDefault: () => { secondPrevented = true; },
    stopImmediatePropagation: () => {},
  });
  assert.equal(secondPrevented, false);
});

test('OPEN-1: drag pointermove fallback relays clear to sibling frames and stays quiet while idle', () => {
  const win = createEventHub();
  const messenger = createFakeMessenger();
  const settings = readSettings({ drag: true });
  const dom = {
    originsHere: () => ['https://example.com'],
    pathOf: () => ['link'],
    linkIn: () => null,
    targetUrl: () => 'https://drag.test/',
    isOutsideLink: () => false,
    selectedText: () => '',
  };

  createTriggers({ win, doc: {}, dom, messenger, getSettings: () => settings, getState: () => ({ isPinnedTab: false }) });

  // Pointermove while idle sends nothing.
  win.dispatch('pointermove', { buttons: 0, screenX: 0, screenY: 0 });
  assert.deepEqual(messenger.sent, []);

  // Dragstart relays target; pointermove (when dragend was missed) relays undefined once.
  win.dispatch('dragstart', {
    isTrusted: true,
    screenX: 10,
    screenY: 20,
    dataTransfer: { types: ['text/uri-list'], setData() {} },
  });
  win.dispatch('pointermove', { buttons: 0, screenX: 30, screenY: 20 });
  win.dispatch('pointermove', { buttons: 0, screenX: 40, screenY: 20 });
  assert.deepEqual(messenger.sent, [
    { type: MSG.DRAGGED, target: { url: 'https://drag.test/', screenX: 10, screenY: 20 } },
    { type: MSG.DRAGGED, target: undefined },
  ]);
});

test('OPEN-1: double-tap avoids triple-tap re-trigger, recovers from slow first tap, and resets on blur', () => {
  const win = createEventHub();
  const messenger = createFakeMessenger();
  const settings = readSettings({ doubleTap: true, modifier: 'shift' });
  const dom = {
    originsHere: () => ['https://example.com'],
    pathOf: () => [],
    linkIn: () => null,
    targetUrl: () => undefined,
    isOutsideLink: () => false,
    selectedText: () => '',
  };

  createTriggers({ win, doc: {}, dom, messenger, getSettings: () => settings, getState: () => ({ isPinnedTab: false }), perf: { timeOrigin: 0 } });

  const tap = (downAt, upAt) => {
    win.dispatch('keydown', {
      isTrusted: true, isComposing: false, repeat: false, key: 'Shift', code: 'ShiftLeft',
      shiftKey: true, ctrlKey: false, altKey: false, metaKey: false, timeStamp: downAt,
      composedPath: () => [{ matches: () => false }], getModifierState: () => false,
    });
    win.dispatch('keyup', {
      isTrusted: true, isComposing: false, key: 'Shift', code: 'ShiftLeft',
      shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, timeStamp: upAt,
      preventDefault: () => {}, getModifierState: () => false,
    });
  };

  // Three quick taps fire only once (taps 1+2), never on tap 3.
  tap(100, 150);
  tap(250, 300);
  tap(400, 450);
  assert.deepEqual(messenger.sent.filter((m) => m.type === MSG.DOUBLE_TAP), [{ type: MSG.DOUBLE_TAP, since: 100 }]);

  // Slow gap between tap 1 and tap 2 lets tap 2+3 fire as a pair.
  messenger.sent.length = 0;
  tap(1000, 1050);
  tap(1550, 1700); // 1700 - 1000 = 700 > 600, so tap 2 becomes the new first tap
  tap(1800, 1850); // 1850 - 1550 = 300 <= 600
  assert.deepEqual(messenger.sent.filter((m) => m.type === MSG.DOUBLE_TAP), [{ type: MSG.DOUBLE_TAP, since: 1550 }]);

  // Blur clears a pending first tap.
  messenger.sent.length = 0;
  tap(3000, 3050);
  win.dispatch('blur', {});
  tap(3150, 3200);
  assert.deepEqual(messenger.sent.filter((m) => m.type === MSG.DOUBLE_TAP), []);
});

test('ACT-4: dimmer ignores focus/blur after clearing, skips port when dimAmount is 0, and guards confirmed cover', () => {
  const win = createEventHub();
  win.top = win;
  const messenger = createFakeMessenger();
  let settings = readSettings({ dim: true, dimAmount: 0 });
  let connects = 0;
  const origConnect = messenger.connectUnconfirmed.bind(messenger);
  messenger.connectUnconfirmed = (cb) => { connects++; return origConnect(cb); };

  const created = [];
  const doc = {
    documentElement: { append(el) { el.isConnected = true; } },
    createElement() {
      const styles = new Map();
      let mutations = 0;
      const el = {
        isConnected: false,
        popover: '',
        get mutations() { return mutations; },
        style: { setProperty(k, v) { mutations++; styles.set(k, v); }, get: (k) => styles.get(k) },
        showPopover() {},
        remove() { el.isConnected = false; },
      };
      created.push(el);
      return el;
    },
  };

  const dimmer = createDimmer({ win, doc, messenger, getSettings: () => settings });
  dimmer.dimAhead();
  assert.equal(connects, 0);
  assert.equal(created.length, 0);

  // Confirm dimming, then dimAhead again: keeps confirmed state without opening a port.
  settings = readSettings({ dim: true, dimAmount: 25 });
  messenger.receive({ type: MSG.DIM, amount: 25 });
  assert.equal(created.length, 1);
  dimmer.dimAhead();
  assert.equal(connects, 0);
  assert.equal(created[0].isConnected, true);

  // After clearing, focus/blur do not mutate the removed cover.
  messenger.receive({ type: MSG.DIM, amount: 0 });
  const mutationsAfterClear = created[0].mutations;
  win.dispatch('focus', { isTrusted: true });
  win.dispatch('blur', { isTrusted: true });
  assert.equal(created[0].mutations, mutationsAfterClear);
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
