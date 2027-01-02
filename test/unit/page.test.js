const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { readSettings } = require('../../extension/lib/settings.js');
const { MSG } = require('../../extension/lib/protocol.js');
const { createPage } = require('../../extension/lib/page.js');

function createFakeRuntime() {
  const sent = [];
  const listeners = [];
  const ports = [];
  const runtime = {
    id: 'ext-id',
    sendMessage(message) {
      sent.push(message);
      return Promise.resolve();
    },
    connect() {
      const disconnectListeners = [];
      const port = {
        active: true,
        onDisconnect: { addListener: (fn) => disconnectListeners.push(fn) },
        disconnect() { this.active = false; },
        triggerDisconnect() {
          if (!this.active) return;
          this.active = false;
          for (const fn of [...disconnectListeners]) fn();
        },
      };
      ports.push(port);
      return port;
    },
    onMessage: { addListener: (fn) => listeners.push(fn) },
  };
  return {
    runtime,
    sent,
    ports,
    receive(message, sender = {}) {
      let response;
      for (const fn of listeners) fn(message, sender, (r) => { response = r; });
      return response;
    },
    disconnectActivePorts() {
      for (const port of [...ports]) port.triggerDisconnect();
    },
  };
}

function createFakeStorage(initial = {}) {
  const data = structuredClone(initial);
  const listeners = [];
  return {
    data,
    storage: {
      sync: {
        async get() { return structuredClone(data); },
        onChanged: { addListener: (fn) => listeners.push(fn) },
      },
    },
    async update(patch) {
      Object.assign(data, structuredClone(patch));
      await Promise.all(listeners.map((fn) => fn(patch)));
    },
  };
}

function createHarness({
  settings = {},
  title = 'Page',
  contentType = 'text/html',
  isTop = true,
  canDim = true,
  standalone = false,
  dom: domOverrides = {},
} = {}) {
  const captureListeners = new Map();
  const bubbleListeners = new Map();
  const docListeners = new Map();
  const observers = [];
  const timers = new Map();
  let nextTimer = 1;
  let scheduledCount = 0;
  let now = 1000;
  const createdCovers = [];
  let titleElementsCreated = 0;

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
    performance: { now: () => now, timeOrigin: 0 },
    matchMedia: () => ({ matches: standalone, addEventListener() {} }),
    open: () => ({}),
    SVGElement: class SVGElement {},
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
      let stopped = false;
      const origStop = event.stopImmediatePropagation;
      event.preventDefault ??= () => { event.defaultPrevented = true; };
      event.composedPath ??= () => [{ matches: () => false }];
      event.getModifierState ??= () => false;
      event.stopImmediatePropagation = () => {
        stopped = true;
        event.cancelBubble = true;
        origStop?.();
      };
      for (const fn of [...(captureListeners.get(type) ?? [])]) {
        if (stopped) break;
        fn(event);
      }
      if (!stopped) {
        for (const fn of [...(bubbleListeners.get(type) ?? [])]) {
          if (stopped) break;
          fn(event);
        }
      }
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
    hasFocus: () => true,
    activeElement: { matches: () => false },
    documentElement: {
      append(el) {
        el.isConnected = true;
        el.connected = true;
        if (el.tag === 'title') standInConnected = true;
      },
    },
    createElement(tag) {
      if (tag === 'title') {
        titleElementsCreated++;
        return {
          tag,
          text: '',
          connected: false,
          remove() { this.connected = false; standInConnected = false; },
        };
      }
      const styles = new Map();
      let mutations = 0;
      const el = {
        tag,
        isConnected: false,
        popover: '',
        get mutations() { return mutations; },
        style: { setProperty(k, v) { mutations++; styles.set(k, v); }, get: (k) => styles.get(k) },
        showPopover() {},
        remove() { el.isConnected = false; },
      };
      createdCovers.push(el);
      return el;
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

  const dom = {
    originsHere: () => ['https://example.com'],
    pathOf: () => [],
    pathInside: () => [{}],
    linkIn: () => null,
    linkUrl: () => undefined,
    targetUrl: () => undefined,
    isOutsideLink: () => false,
    isOnSelection: () => false,
    selectedText: () => '',
    asksForNewTab: () => false,
    openElements: () => [],
    ...domOverrides,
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

  const rt = createFakeRuntime();
  const st = createFakeStorage(settings);
  const page = createPage({
    win,
    doc,
    runtime: rt.runtime,
    storage: st.storage,
    dom,
    clock,
    perf: win.performance,
    canDim,
    initialSettings: readSettings(settings),
  });

  const runTimers = () => {
    for (const [id, { fn }] of [...timers.entries()]) {
      timers.delete(id);
      fn();
    }
  };

  return {
    page,
    win,
    doc,
    rt,
    st,
    observers,
    timers,
    createdCovers,
    runTimers,
    get scheduledCount() { return scheduledCount; },
    get titleElementsCreated() { return titleElementsCreated; },
    advance(ms) { now += ms; },
  };
}

test('OPEN-1, SITE-1: modifier+click opens target and dims ahead unless site is blocked', async () => {
  const h = createHarness({
    dom: { pathOf: () => ['link'], targetUrl: () => 'https://target.test/', isOutsideLink: () => true },
  });

  let prevented = false;
  let stopped = false;
  h.win.dispatch('click', {
    isTrusted: true, shiftKey: true, ctrlKey: false, altKey: false, metaKey: false,
    detail: 1, screenX: 120, screenY: 240,
    preventDefault: () => { prevented = true; },
    stopImmediatePropagation: () => { stopped = true; },
  });
  assert.equal(prevented, true);
  assert.equal(stopped, true);
  assert.equal(h.createdCovers.length, 1);
  assert.equal(h.createdCovers[0].isConnected, true);
  assert.deepEqual(h.rt.sent, [{ type: MSG.OPEN, url: 'https://target.test/', pointer: { x: 120, y: 240 } }]);

  // Blocked site suppresses modifier+click.
  await h.st.update({ blockedSites: ['example.com'] });
  h.rt.sent.length = 0;
  h.win.dispatch('click', {
    isTrusted: true, shiftKey: true, ctrlKey: false, altKey: false, metaKey: false,
    detail: 1, screenX: 10, screenY: 20,
  });
  assert.deepEqual(h.rt.sent, []);
});

test('KEY-1, POS-1: hotkeys, wake, and context menu pointer work cleanly through page module', () => {
  const h = createHarness({ dom: { selectedText: () => 'hello world' } });

  h.win.dispatch('contextmenu', { isTrusted: true, button: 2, screenX: 300, screenY: 400 });
  assert.deepEqual(h.rt.sent.at(-1), { type: MSG.MENU_OPENED, pointer: { x: 300, y: 400 } });
  assert.deepEqual(h.rt.receive({ type: MSG.MENU_POINTER_QUERY }), { x: 300, y: 400 });

  // Pressing Alt+S triggers hotkeySearch with selected text.
  let prevented = false;
  h.win.dispatch('keydown', {
    isTrusted: true, isComposing: false, repeat: false,
    key: 's', code: 'KeyS', altKey: true, ctrlKey: false, metaKey: false, shiftKey: false,
    composedPath: () => [{ matches: () => false }],
    getModifierState: () => false,
    preventDefault: () => { prevented = true; },
  });
  assert.equal(prevented, true);
  assert.deepEqual(h.rt.sent.at(-1), { type: MSG.HOTKEY_SEARCH, text: 'hello world' });
});

test('ACT-4: dimmer dims ahead on click, clears on port disconnect, and toggles visibility on focus/blur', () => {
  const h = createHarness({
    settings: { dim: true, dimAmount: 30 },
    dom: { pathOf: () => ['link'], targetUrl: () => 'https://target.test/' },
  });

  h.win.dispatch('click', { isTrusted: true, shiftKey: true, ctrlKey: false, altKey: false, metaKey: false, detail: 1, screenX: 10, screenY: 20 });
  assert.equal(h.createdCovers.length, 1);
  assert.equal(h.createdCovers[0].isConnected, true);

  h.win.dispatch('focus', { isTrusted: true });
  assert.equal(h.createdCovers[0].style.get('display'), 'none');
  h.win.dispatch('blur', { isTrusted: true });
  assert.equal(h.createdCovers[0].style.get('display'), 'block');

  // Worker stops before confirmation -> optimistic cover clears.
  h.rt.disconnectActivePorts();
  assert.equal(h.createdCovers[0].isConnected, false);

  // Confirmed dim message mounts cover and stays through port disconnects, clearing on amount 0.
  h.rt.receive({ type: MSG.DIM, amount: 40 });
  assert.equal(h.createdCovers.length, 2);
  assert.equal(h.createdCovers[1].isConnected, true);
  h.rt.receive({ type: MSG.DIM, amount: 0 });
  assert.equal(h.createdCovers[1].isConnected, false);
});

test('ACT-4: dimmer ignores focus/blur after clearing, skips port when dimAmount is 0, and respects canDim: false', () => {
  const h = createHarness({
    settings: { dim: true, dimAmount: 0 },
    dom: { pathOf: () => ['link'], targetUrl: () => 'https://target.test/' },
  });

  h.win.dispatch('click', { isTrusted: true, shiftKey: true, ctrlKey: false, altKey: false, metaKey: false, detail: 1, screenX: 10, screenY: 20 });
  assert.equal(h.rt.ports.length, 0);
  assert.equal(h.createdCovers.length, 0);

  // Confirm dimming, then click again: keeps confirmed cover without opening a port.
  h.st.data.dimAmount = 25;
  h.page.loadSettings();
  h.rt.receive({ type: MSG.DIM, amount: 25 });
  assert.equal(h.createdCovers.length, 1);
  h.win.dispatch('click', { isTrusted: true, shiftKey: true, ctrlKey: false, altKey: false, metaKey: false, detail: 1, screenX: 10, screenY: 20 });
  assert.equal(h.rt.ports.length, 0);
  assert.equal(h.createdCovers[0].isConnected, true);

  // After clearing, focus/blur do not mutate the removed cover.
  h.rt.receive({ type: MSG.DIM, amount: 0 });
  const mutationsAfterClear = h.createdCovers[0].mutations;
  h.win.dispatch('focus', { isTrusted: true });
  h.win.dispatch('blur', { isTrusted: true });
  assert.equal(h.createdCovers[0].mutations, mutationsAfterClear);

  // Extension pages (canDim: false) never mount a dim cover.
  const noDim = createHarness({ canDim: false, settings: { dim: true, dimAmount: 30 } });
  noDim.rt.receive({ type: MSG.DIM, amount: 30 });
  assert.equal(noDim.createdCovers.length, 0);
});

test('OPEN-1: long press drops press state on cancel and swallows post-fire dragstart and click', () => {
  const h = createHarness({
    settings: { longPress: true, longPressMs: 600 },
    dom: { pathOf: () => ['link'], targetUrl: () => 'https://press.test/' },
  });

  // Start press, then move past slop -> cancels timer without opening.
  h.win.dispatch('pointerdown', { isTrusted: true, button: 0, pointerType: 'mouse', screenX: 10, screenY: 10 });
  assert.equal(h.timers.size, 1);
  h.win.dispatch('pointermove', { isTrusted: true, buttons: 1, screenX: 25, screenY: 10 });
  assert.equal(h.timers.size, 0);
  assert.deepEqual(h.rt.sent, []);

  // Start press and let it fire -> opens target, then swallows both dragstart and click.
  h.win.dispatch('pointerdown', { isTrusted: true, button: 0, pointerType: 'mouse', screenX: 10, screenY: 10 });
  h.runTimers();
  assert.deepEqual(h.rt.sent, [{ type: MSG.OPEN, url: 'https://press.test/', pointer: { x: 10, y: 10 } }]);

  let dragPrevented = false;
  h.win.dispatch('dragstart', {
    isTrusted: true,
    preventDefault: () => { dragPrevented = true; },
  });
  assert.equal(dragPrevented, true);

  let clickPrevented = false;
  h.win.dispatch('click', {
    isTrusted: true, detail: 1,
    preventDefault: () => { clickPrevented = true; },
  });
  assert.equal(clickPrevented, true);

  // Subsequent click is no longer swallowed.
  let nextPrevented = false;
  h.win.dispatch('click', {
    isTrusted: true, detail: 1,
    preventDefault: () => { nextPrevented = true; },
  });
  assert.equal(nextPrevented, false);
});

test('OPEN-1: drag pointermove fallback relays clear to sibling frames and stays quiet while idle', () => {
  const h = createHarness({
    settings: { drag: true },
    dom: { pathOf: () => ['link'], targetUrl: () => 'https://drag.test/' },
  });

  h.win.dispatch('pointermove', { isTrusted: true, screenX: 1, screenY: 1 });
  assert.deepEqual(h.rt.sent, []);

  h.win.dispatch('dragstart', {
    isTrusted: true, screenX: 100, screenY: 100,
    dataTransfer: { types: ['text/uri-list'], setData() {} },
  });
  assert.deepEqual(h.rt.sent.at(-1), { type: MSG.DRAGGED, target: { url: 'https://drag.test/', screenX: 100, screenY: 100 } });

  h.win.dispatch('pointermove', { isTrusted: true, screenX: 110, screenY: 100 });
  assert.deepEqual(h.rt.sent.at(-1), { type: MSG.DRAGGED, target: undefined });

  const count = h.rt.sent.length;
  h.win.dispatch('pointermove', { isTrusted: true, screenX: 120, screenY: 100 });
  assert.equal(h.rt.sent.length, count);
});

test('OPEN-1: double-tap avoids triple-tap re-trigger, recovers from slow first tap, and resets on blur', () => {
  const h = createHarness({ settings: { doubleTap: true, modifier: 'shift' } });

  const tap = (downAt, upAt) => {
    h.win.dispatch('keydown', {
      isTrusted: true, isComposing: false, repeat: false, key: 'Shift', code: 'ShiftLeft',
      shiftKey: true, ctrlKey: false, altKey: false, metaKey: false, timeStamp: downAt,
      composedPath: () => [{ matches: () => false }], getModifierState: () => false,
    });
    h.win.dispatch('keyup', {
      isTrusted: true, isComposing: false, key: 'Shift', code: 'ShiftLeft',
      shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, timeStamp: upAt,
      getModifierState: () => false,
    });
  };

  // Three quick taps fire only once (taps 1+2), never on tap 3.
  tap(100, 150);
  tap(250, 300);
  tap(400, 450);
  assert.deepEqual(h.rt.sent.filter((m) => m.type === MSG.DOUBLE_TAP), [{ type: MSG.DOUBLE_TAP, since: 100 }]);

  // Slow gap between tap 1 and tap 2 lets tap 2+3 fire as a pair.
  h.rt.sent.length = 0;
  tap(1000, 1050);
  tap(1550, 1700);
  tap(1800, 1850);
  assert.deepEqual(h.rt.sent.filter((m) => m.type === MSG.DOUBLE_TAP), [{ type: MSG.DOUBLE_TAP, since: 1550 }]);

  // Blur clears a pending first tap.
  h.rt.sent.length = 0;
  tap(3000, 3050);
  h.win.dispatch('blur', {});
  tap(3150, 3200);
  assert.deepEqual(h.rt.sent.filter((m) => m.type === MSG.DOUBLE_TAP), []);
});

test('CLOSE-2: overlapping Esc presses keep independent open-element snapshots', () => {
  const dialog = { isConnected: true, open: true, matches: (sel) => sel.includes('dialog[open]') && dialog.open };
  let openList = [dialog];
  const h = createHarness({
    settings: { closeOnEsc: true },
    dom: { openElements: () => [...openList] },
  });
  h.rt.receive({ type: MSG.IN_POPUP, inPopup: true, pinned: false });

  const esc1 = { key: 'Escape', isTrusted: true, cancelBubble: false, repeat: false, isComposing: false, defaultPrevented: false, timeStamp: 100 };
  h.win.dispatch('keydown', esc1);
  dialog.open = false;
  openList = [];

  const esc2 = { key: 'Escape', isTrusted: true, cancelBubble: false, repeat: false, isComposing: false, defaultPrevented: true, timeStamp: 110 };
  h.win.dispatch('keydown', esc2);

  h.runTimers();
  assert.deepEqual(h.rt.sent.filter((m) => m.type === MSG.CLOSE_POPUP), []);
});

test('ACT-2: pinTitle allocates lazily only in popup, ignores unrelated messages/mutations, and checks MSG.TITLE', () => {
  const h = createHarness({ title: 'Home' });

  // Normal tab: no stand-in title element or title MutationObserver allocated at startup.
  assert.equal(h.titleElementsCreated, 0);
  assert.equal(h.observers.length, 0);

  // Normal pinned tab response still does not allocate pinTitle.
  h.rt.receive({ type: MSG.IN_POPUP, inPopup: false, isPinnedTab: true, title: 'Normal Tab' });
  assert.equal(h.titleElementsCreated, 0);
  assert.equal(h.observers.length, 0);
  assert.equal(h.page.getState().isPinnedTab, true);

  // Unrelated message carrying a `.title` field is ignored.
  h.rt.receive({ type: MSG.DRAGGED, target: undefined, title: 'Spoofed' });
  assert.equal(h.titleElementsCreated, 0);

  // Entering pinned popup lazily initializes pinTitle and marks the title.
  h.rt.receive({ type: MSG.IN_POPUP, inPopup: true, pinned: true });
  assert.equal(h.titleElementsCreated, 1);
  assert.equal(h.doc.title, '📌 Home');

  const titleObserver = h.observers[0];
  h.advance(20);
  titleObserver.trigger();
  titleObserver.trigger();
  assert.equal(h.scheduledCount, 0);

  // Page changes title within 100ms of marking -> schedules ONE throttled timer.
  h.doc.title = 'Updated';
  titleObserver.trigger();
  assert.equal(h.scheduledCount, 1);

  h.advance(30);
  titleObserver.trigger();
  h.advance(30);
  titleObserver.trigger();
  assert.equal(h.scheduledCount, 1);
  assert.equal(h.timers.size, 1);

  h.advance(50);
  h.runTimers();
  assert.equal(h.doc.title, '📌 Updated');

  h.rt.receive({ type: MSG.IN_POPUP, inPopup: true, pinned: false });
  assert.equal(h.doc.title, 'Updated');
});

test('ACT-2: PDF popup updates title via explicit MSG.TITLE message', () => {
  const h = createHarness({ title: '', contentType: 'application/pdf' });
  h.rt.receive({ type: MSG.IN_POPUP, inPopup: true, pinned: true, title: 'report.pdf' });
  assert.equal(h.doc.title, '📌 report.pdf');

  // Unrelated message with .title must not overwrite PDF title.
  h.rt.receive({ type: MSG.WAKE, title: 'ignored.pdf' });
  assert.equal(h.doc.title, '📌 report.pdf');

  h.advance(150);
  h.rt.receive({ type: MSG.TITLE, title: 'renamed.pdf' });
  assert.equal(h.doc.title, '📌 renamed.pdf');
});

test('OPEN-7: enabling pinnedTabLinks queries background once and handles outside clicks', async () => {
  const h = createHarness({
    settings: { pinnedTabLinks: false },
    dom: { pathOf: () => ['link'], targetUrl: () => 'https://outside.test/', isOutsideLink: () => true },
  });
  await h.page.loadSettings();
  assert.deepEqual(h.rt.sent, []);

  // Turning pinnedTabLinks on queries whether this tab is pinned.
  await h.st.update({ pinnedTabLinks: true });
  assert.deepEqual(h.rt.sent, [{ type: MSG.IN_POPUP_QUERY }]);

  // Another unrelated setting change while pinnedTabLinks stays true does not re-query.
  await h.st.update({ dim: false });
  assert.equal(h.rt.sent.length, 1);

  h.rt.receive({ type: MSG.IN_POPUP, inPopup: false, isPinnedTab: true });
  h.win.dispatch('click', { isTrusted: true, detail: 1, screenX: 50, screenY: 60 });
  assert.deepEqual(h.rt.sent.at(-1), { type: MSG.OPEN, url: 'https://outside.test/', pointer: { x: 50, y: 60 } });
});

test('OPEN-4: link target hijack restores original target and aborts cleanly after repeated overrides', () => {
  const attrs = new Map([['target', '_blank']]);
  const link = {
    hasAttribute: (k) => attrs.has(k),
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    setAttribute: (k, v) => attrs.set(k, v),
    removeAttribute: (k) => attrs.delete(k),
  };
  const h = createHarness({
    dom: {
      pathOf: () => [link],
      linkIn: () => link,
      linkUrl: () => 'https://example.test/next',
      asksForNewTab: () => attrs.get('target') === '_blank',
    },
  });
  h.rt.receive({ type: MSG.IN_POPUP, inPopup: true, pinned: false });

  h.win.dispatch('click', { isTrusted: true, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false });
  assert.equal(attrs.get('target'), '_top');
  h.runTimers();
  assert.equal(attrs.get('target'), '_blank');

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

test('OPEN-1: manifest.json and no-page.html load the exact same page script list', () => {
  const root = path.join(__dirname, '../../extension');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  const html = fs.readFileSync(path.join(root, 'no-page.html'), 'utf8');
  const htmlScripts = [...html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(htmlScripts, manifest.content_scripts[0].js);
  for (const script of htmlScripts) {
    assert.ok(fs.existsSync(path.join(root, script)), `Missing script ${script}`);
  }
});
