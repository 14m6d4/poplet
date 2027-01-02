const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readSettings } = require('../../extension/lib/settings.js');
const { MSG } = require('../../extension/lib/protocol.js');
const { createInPopup } = require('../../extension/lib/in-popup.js');

function createHarness({ title = 'Page', contentType = 'text/html', isTop = true } = {}) {
  const captureListeners = new Map();
  const bubbleListeners = new Map();
  const docListeners = new Map();
  const observers = [];
  const timers = new Map();
  let nextTimer = 1;
  let scheduledCount = 0;
  let now = 1000;

  class FakeMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.active = false;
      observers.push(this);
    }
    observe() { this.active = true; }
    disconnect() { this.active = false; }
    trigger() { if (this.active) this.cb([]); }
  }

  const win = {
    MutationObserver: FakeMutationObserver,
    performance: { now: () => now },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    open: () => ({}),
    addEventListener(type, fn, opts) {
      const capture = opts === true || Boolean(opts?.capture);
      const map = capture ? captureListeners : bubbleListeners;
      if (!map.has(type)) map.set(type, []);
      map.get(type).push(fn);
    },
    removeEventListener(type, fn, opts) {
      const capture = opts === true || Boolean(opts?.capture);
      const map = capture ? captureListeners : bubbleListeners;
      const list = map.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatch(type, event) {
      for (const fn of [...(captureListeners.get(type) ?? [])]) fn(event);
      for (const fn of [...(bubbleListeners.get(type) ?? [])]) fn(event);
    },
  };
  win.top = isTop ? win : {};

  let standInConnected = false;
  const doc = {
    title,
    contentType,
    readyState: 'complete',
    head: {},
    fullscreenElement: null,
    documentElement: {
      append(el) { el.connected = true; standInConnected = true; },
    },
    createElement() {
      return {
        text: '',
        connected: false,
        remove() { this.connected = false; standInConnected = false; },
      };
    },
    querySelector: () => (standInConnected ? { standIn: true } : null),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = docListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
  };

  const sent = [];
  const msgListeners = [];
  const messenger = {
    sent,
    isAlive: () => true,
    askInPopup: () => sent.push({ type: MSG.IN_POPUP_QUERY }),
    closePopup: () => sent.push({ type: MSG.CLOSE_POPUP }),
    wake: () => sent.push({ type: MSG.WAKE }),
    onMessage: (fn) => msgListeners.push(fn),
    receive: (msg) => { for (const fn of msgListeners) fn(msg); },
  };

  const clock = {
    setTimeout(fn, ms) {
      scheduledCount++;
      const id = nextTimer++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
  };

  const runTimers = () => {
    for (const [id, { fn }] of [...timers.entries()]) {
      timers.delete(id);
      fn();
    }
  };

  return {
    win,
    doc,
    messenger,
    clock,
    observers,
    timers,
    runTimers,
    get scheduledCount() { return scheduledCount; },
    advance(ms) { now += ms; },
  };
}

test('CLOSE-2: overlapping Esc presses keep independent open-element snapshots', () => {
  const h = createHarness();
  const state = { inPopup: true, isPinnedTab: false };
  const settings = readSettings({ closeOnEsc: true });

  // First Esc sees an open dialog that the page closes; second Esc runs before the first timeout settles and sees none.
  const dialog = { isConnected: true, open: true, matches: (sel) => sel.includes('dialog[open]') && dialog.open };
  let openList = [dialog];
  const dom = {
    openElements: () => [...openList],
    linkIn: () => null,
    pathOf: () => [],
  };

  createInPopup({ win: h.win, doc: h.doc, dom, messenger: h.messenger, getSettings: () => settings, state, clock: h.clock });

  const esc1 = { key: 'Escape', isTrusted: true, cancelBubble: false, repeat: false, isComposing: false, defaultPrevented: false, timeStamp: 100 };
  h.win.dispatch('keydown', esc1);
  // Page closes the dialog during/after esc1.
  dialog.open = false;
  openList = [];

  // Second Esc fires before esc1's post-turn timeout runs (e.g., dialog is already closed now).
  const esc2 = { key: 'Escape', isTrusted: true, cancelBubble: false, repeat: false, isComposing: false, defaultPrevented: true, timeStamp: 110 };
  h.win.dispatch('keydown', esc2);

  h.runTimers();
  // esc1 saw dialog open and then closed -> must NOT close popup; esc2 was defaultPrevented -> must NOT close popup.
  assert.deepEqual(h.messenger.sent.filter((m) => m.type === MSG.CLOSE_POPUP), []);
});

test('ACT-2: pinned title ignores unrelated DOM mutations and does not starve throttled updates', () => {
  const h = createHarness({ title: 'Home' });
  const state = { inPopup: true, isPinnedTab: false };
  const dom = { openElements: () => [], linkIn: () => null, pathOf: () => [] };

  createInPopup({ win: h.win, doc: h.doc, dom, messenger: h.messenger, getSettings: () => readSettings({}), state, clock: h.clock });

  h.messenger.receive({ type: MSG.IN_POPUP, inPopup: true, pinned: true });
  assert.equal(h.doc.title, '📌 Home');

  const titleObserver = h.observers[0];
  // Unrelated body mutations within 100ms while title is still marked must not schedule any timer.
  h.advance(20);
  titleObserver.trigger();
  titleObserver.trigger();
  assert.equal(h.scheduledCount, 0);

  // Page changes title within 100ms of marking -> schedules ONE throttled timer.
  h.doc.title = 'Updated';
  titleObserver.trigger();
  assert.equal(h.scheduledCount, 1);

  // Further rapid mutations while throttled do not reset/starve the pending timer.
  h.advance(30);
  titleObserver.trigger();
  h.advance(30);
  titleObserver.trigger();
  assert.equal(h.scheduledCount, 1);
  assert.equal(h.timers.size, 1);

  // Timer fires and marks the new title; unpin restores it cleanly.
  h.advance(50);
  h.runTimers();
  assert.equal(h.doc.title, '📌 Updated');

  h.messenger.receive({ type: MSG.IN_POPUP, inPopup: true, pinned: false });
  assert.equal(h.doc.title, 'Updated');
});

test('OPEN-4: link target hijack restores original target and aborts cleanly after repeated overrides', () => {
  const h = createHarness();
  const state = { inPopup: true, isPinnedTab: false };
  const attrs = new Map([['target', '_blank']]);
  const link = {
    hasAttribute: (k) => attrs.has(k),
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    setAttribute: (k, v) => attrs.set(k, v),
    removeAttribute: (k) => attrs.delete(k),
  };
  const dom = {
    openElements: () => [],
    pathOf: () => [link],
    linkIn: () => link,
    linkUrl: () => 'https://example.test/next',
    asksForNewTab: () => attrs.get('target') === '_blank',
  };

  createInPopup({ win: h.win, doc: h.doc, dom, messenger: h.messenger, getSettings: () => readSettings({}), state, clock: h.clock });

  // Normal hijack overrides to _top during click, then restores _blank on timeout.
  h.win.dispatch('click', { isTrusted: true, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false });
  assert.equal(attrs.get('target'), '_top');
  h.runTimers();
  assert.equal(attrs.get('target'), '_blank');

  // Fighting page that keeps resetting target="_blank" aborts after 10 tries and disconnects observer.
  h.win.dispatch('click', { isTrusted: true, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false });
  const linkObserver = h.observers.at(-1);
  for (let i = 0; i < 12; i++) {
    attrs.set('target', '_blank');
    linkObserver.trigger();
  }
  assert.equal(linkObserver.active, false);
  assert.equal(attrs.get('target'), '_blank');
  h.runTimers();
  assert.equal(attrs.get('target'), '_blank');
});
