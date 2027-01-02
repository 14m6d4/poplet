const { test } = require('node:test');
const assert = require('node:assert/strict');
const { arb, forAll, forAllAsync } = require('./prop.js');
const { readSettings } = require('../../extension/lib/settings.js');
const { MSG } = require('../../extension/lib/protocol.js');
const { createPage } = require('../../extension/lib/page.js');
const { createOptions } = require('../../extension/lib/options.js');

function createDomTarget() {
  const capture = new Map();
  const bubble = new Map();
  return {
    matches: () => false,
    addEventListener(type, fn, opts) {
      const isCap = opts === true || Boolean(opts?.capture);
      const map = isCap ? capture : bubble;
      if (!map.has(type)) map.set(type, []);
      const entry = { fn, signal: opts?.signal };
      map.get(type).push(entry);
      opts?.signal?.addEventListener('abort', () => {
        const list = map.get(type);
        const idx = list?.indexOf(entry) ?? -1;
        if (idx >= 0) list.splice(idx, 1);
      });
    },
    removeEventListener(type, fn, opts) {
      const isCap = opts === true || Boolean(opts?.capture);
      const map = isCap ? capture : bubble;
      const list = map.get(type);
      if (!list) return;
      const idx = list.findIndex((e) => e.fn === fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    fire(type, event, isCap) {
      const map = isCap ? capture : bubble;
      for (const entry of [...(map.get(type) ?? [])]) {
        if (entry.signal?.aborted) continue;
        entry.fn(event);
      }
    },
  };
}

function createFakeWin() {
  const target = createDomTarget();
  const win = {
    ...target,
    SVGElement: class SVGElement {},
    performance: { now: () => 0, timeOrigin: 0 },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    dispatch(type, event, innerNode) {
      event.preventDefault ??= () => { event.defaultPrevented = true; };
      event.stopImmediatePropagation ??= () => { event.cancelBubble = true; };
      event.currentTarget = win;
      event.eventPhase = 1;
      win.fire(type, event, true);
      if (innerNode) {
        event.currentTarget = innerNode;
        event.eventPhase = 2;
        innerNode.fire(type, event, true);
        innerNode.fire(type, event, false);
      }
      event.currentTarget = win;
      event.eventPhase = 3;
      win.fire(type, event, false);
    },
  };
  win.top = win;
  return win;
}

function createFakeRuntime() {
  const sent = [];
  const msgListeners = [];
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
    onMessage: { addListener: (fn) => msgListeners.push(fn) },
  };
  return {
    runtime,
    sent,
    ports,
    disconnectActivePorts() {
      for (const port of [...ports]) port.triggerDisconnect();
    },
    receive(message, sender = {}) {
      let response;
      for (const fn of msgListeners) fn(message, sender, (r) => { response = r; });
      return response;
    },
  };
}

function createFakeStorage(initial = {}) {
  let data = structuredClone(initial);
  const listeners = [];
  return {
    storage: {
      sync: {
        async get() { return structuredClone(data); },
        onChanged: { addListener: (fn) => listeners.push(fn) },
      },
    },
    async set(next) {
      data = structuredClone(next);
      await Promise.all(listeners.map((fn) => fn(next)));
    },
  };
}

function createStubDoc(overrides = {}) {
  return {
    title: 'T',
    contentType: 'text/html',
    readyState: 'complete',
    head: {},
    fullscreenElement: null,
    documentElement: { append() {} },
    createElement: () => ({ text: '', style: { setProperty() {} }, showPopover() {}, remove() {} }),
    querySelector: () => null,
    addEventListener() {},
    removeEventListener() {},
    ...overrides,
  };
}

// --- page.js: triggers ---

// Covers 50c6fc0 (quick drag), c6aef5e (refused drop with dropEffect 'none'), 5879ffa (blocked mid-drag)
test('prop (50c6fc0, c6aef5e, 5879ffa): drag opens iff not blocked, not accepted by page, not cancelled, and far enough', async () => {
  const gen = arb.record({
    dragDistance: arb.int(10, 200),
    dx: arb.int(-250, 250),
    dy: arb.int(-250, 250),
    quickDrag: arb.bool(), // true = dragenter only, false = dragenter + dragover
    pageAction: arb.pick(['none', 'accept-copy', 'refuse-none', 'read-write']),
    blockMidDrag: arb.bool(),
    cancelBeforeDrop: arb.pick(['none', 'dragend', 'pointermove']),
  });

  await forAllAsync(gen, async ({ dragDistance, dx, dy, quickDrag, pageAction, blockMidDrag, cancelBeforeDrop }) => {
    const win = createFakeWin();
    const node = createDomTarget();
    node.matches = (sel) => sel === ':read-write' && pageAction === 'read-write';
    const rt = createFakeRuntime();
    const st = createFakeStorage({ drag: true, dragDistance, blockedSites: [] });
    const dom = {
      originsHere: () => ['https://example.com'],
      pathOf: () => [node, win],
      linkIn: () => null,
      targetUrl: () => 'https://dropped.test/page',
      isOutsideLink: () => false,
      selectedText: () => '',
      openElements: () => [],
    };

    for (const type of ['dragenter', 'dragover']) {
      node.addEventListener(type, (ev) => {
        if (pageAction === 'accept-copy') {
          ev.preventDefault();
          ev.dataTransfer.dropEffect = 'copy';
        } else if (pageAction === 'refuse-none') {
          ev.preventDefault();
          ev.dataTransfer.dropEffect = 'none';
        }
      });
    }

    createPage({
      win, doc: createStubDoc(), runtime: rt.runtime, storage: st.storage, dom, canDim: false,
      initialSettings: readSettings({ drag: true, dragDistance, blockedSites: [] }),
    });

    win.dispatch('dragstart', {
      isTrusted: true,
      screenX: 100,
      screenY: 100,
      dataTransfer: { types: ['text/uri-list'], setData() {} },
    }, node);

    if (blockMidDrag) await st.set({ drag: true, dragDistance, blockedSites: ['example.com'] });

    const phases = quickDrag ? ['dragenter'] : ['dragenter', 'dragover'];
    for (const type of phases) {
      win.dispatch(type, {
        isTrusted: true,
        defaultPrevented: false,
        cancelBubble: false,
        dataTransfer: { dropEffect: 'none', effectAllowed: 'all' },
      }, node);
    }

    if (cancelBeforeDrop === 'dragend') win.dispatch('dragend', { isTrusted: true });
    if (cancelBeforeDrop === 'pointermove') win.dispatch('pointermove', { isTrusted: true, buttons: 0, screenX: 100, screenY: 100 });

    win.dispatch('drop', { isTrusted: true, screenX: 100 + dx, screenY: 100 + dy }, node);

    const opens = rt.sent.filter((m) => m.type === MSG.OPEN);
    const farEnough = Math.hypot(dx, dy) >= dragDistance;
    const shouldOpen = !blockMidDrag && pageAction !== 'accept-copy' && pageAction !== 'read-write'
      && cancelBeforeDrop === 'none' && farEnough;

    assert.equal(opens.length, shouldOpen ? 1 : 0);
    if (cancelBeforeDrop === 'pointermove') {
      assert.deepEqual(rt.sent.filter((m) => m.type === MSG.DRAGGED).at(-1), { type: MSG.DRAGGED, target: undefined });
    }
  }, { name: 'drag-prop', runs: 150 });
});

// Covers 40a3e23 (one popup for double-tap in iframe), 5879ffa (blocked site), plus triple-tap & blur
test('prop (40a3e23, 5879ffa): double-tap obeys 600ms window, mouse interruption, blur, blocked site, and iframe delegation', () => {
  const gen = arb.record({
    blocked: arb.bool(),
    overIframe: arb.bool(),
    mouseUsedBetween: arb.bool(),
    blurBetween: arb.bool(),
    gapMs: arb.int(20, 900),
    thirdTap: arb.bool(),
  });

  forAll(gen, ({ blocked, overIframe, mouseUsedBetween, blurBetween, gapMs, thirdTap }) => {
    const win = createFakeWin();
    const rt = createFakeRuntime();
    const settings = readSettings({ doubleTap: true, modifier: 'shift', blockedSites: blocked ? ['example.com'] : [] });
    const hit = overIframe ? { contentWindow: {} } : {};
    const dom = {
      originsHere: () => ['https://example.com'],
      pathOf: () => [],
      pathInside: () => [hit],
      linkIn: () => null,
      targetUrl: () => 'https://tap.test/',
      isOutsideLink: () => false,
      isOnSelection: () => false,
      selectedText: () => '',
      openElements: () => [],
    };

    createPage({ win, doc: createStubDoc(), runtime: rt.runtime, dom, canDim: false, initialSettings: settings });

    win.dispatch('pointermove', { isTrusted: true, clientX: 50, clientY: 50, screenX: 50, screenY: 50, timeStamp: 10 });

    const tap = (downAt, upAt) => {
      win.dispatch('keydown', {
        isTrusted: true, isComposing: false, repeat: false, key: 'Shift', code: 'ShiftLeft',
        shiftKey: true, ctrlKey: false, altKey: false, metaKey: false, timeStamp: downAt,
        composedPath: () => [{ matches: () => false }], getModifierState: () => false,
      });
      win.dispatch('keyup', {
        isTrusted: true, isComposing: false, key: 'Shift', code: 'ShiftLeft',
        shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, timeStamp: upAt,
        getModifierState: () => false,
      });
    };

    tap(100, 130);
    if (mouseUsedBetween) win.dispatch('wheel', { isTrusted: true, timeStamp: 140 });
    if (blurBetween) win.dispatch('blur', {});
    const t2Down = 130 + gapMs;
    const t2Up = t2Down + 30;
    tap(t2Down, t2Up);
    if (thirdTap) tap(t2Up + 30, t2Up + 60);

    const relays = rt.sent.filter((m) => m.type === MSG.DOUBLE_TAP);
    const firstPairFits = !blocked && !blurBetween && (t2Up - 100 <= 600);
    const secondPairFits = !blocked && thirdTap && !firstPairFits && (t2Up + 60 - t2Down <= 600);
    const expectedRelays = firstPairFits || secondPairFits ? 1 : 0;
    assert.equal(relays.length, expectedRelays);

    for (const r of relays) rt.receive(r);
    const opens = rt.sent.filter((m) => m.type === MSG.OPEN);
    const mouseBlocks = mouseUsedBetween && relays[0] && 140 > relays[0].since;
    const shouldOpen = expectedRelays === 1 && !overIframe && !mouseBlocks;
    assert.equal(opens.length, shouldOpen ? 1 : 0);
  }, { name: 'double-tap-prop', runs: 150 });
});

// Covers d537751: centre a popup opened by keyboard on the source display
test('prop (d537751): keyboard modifier+click (detail 0) always omits pointer; mouse click forwards screen coords', () => {
  forAll(arb.record({
    detail: arb.pick([0, 1, 2]),
    screenX: arb.int(-1920, 3840),
    screenY: arb.int(-1080, 2160),
  }), ({ detail, screenX, screenY }) => {
    const win = createFakeWin();
    const rt = createFakeRuntime();
    const settings = readSettings({ modifierClick: true, modifier: 'shift' });
    const dom = {
      originsHere: () => ['https://example.com'],
      pathOf: () => ['link'],
      linkIn: () => null,
      targetUrl: () => 'https://kb.test/',
      isOutsideLink: () => false,
      selectedText: () => '',
      openElements: () => [],
    };
    createPage({ win, doc: createStubDoc(), runtime: rt.runtime, dom, canDim: false, initialSettings: settings });

    win.dispatch('click', {
      isTrusted: true, shiftKey: true, ctrlKey: false, altKey: false, metaKey: false,
      detail, screenX, screenY,
    });
    assert.deepEqual(rt.sent, [{
      type: MSG.OPEN,
      url: 'https://kb.test/',
      pointer: detail ? { x: screenX, y: screenY } : undefined,
    }]);
  }, { name: 'keyboard-click-prop' });
});

// --- page.js: dimmer ---

// Covers 0b16d3d: end early dimming when worker is gone, keep confirmed dimming when worker stops
test('prop (0b16d3d, ACT-4): dimmer state machine matches reference model across arbitrary event sequences', () => {
  const stepGen = arb.oneOf(
    arb.record({ op: () => 'dimAhead' }),
    arb.record({ op: () => 'msgDim', amount: arb.pick([0, 20, 50]) }),
    arb.record({ op: () => 'focus' }),
    arb.record({ op: () => 'blur' }),
    arb.record({ op: () => 'pagehide' }),
    arb.record({ op: () => 'workerStop' }),
  );

  forAll(arb.record({
    dimEnabled: arb.bool(),
    dimAmount: arb.pick([0, 20, 60]),
    steps: arb.array(stepGen, 1, 20),
  }), ({ dimEnabled, dimAmount, steps }) => {
    const win = createFakeWin();
    const rt = createFakeRuntime();
    const settings = readSettings({ modifierClick: true, modifier: 'shift', dim: dimEnabled, dimAmount });

    let liveCover = null;
    const doc = createStubDoc({
      documentElement: { append(el) { el.isConnected = true; liveCover = el; } },
      createElement() {
        const styles = new Map();
        const el = {
          isConnected: false,
          popover: '',
          style: { setProperty(k, v) { styles.set(k, v); }, get: (k) => styles.get(k) },
          showPopover() {},
          remove() { el.isConnected = false; if (liveCover === el) liveCover = null; },
        };
        return el;
      },
    });
    const dom = {
      originsHere: () => ['https://example.com'],
      pathOf: () => ['link'],
      linkIn: () => null,
      targetUrl: () => 'https://dim.test/',
      isOutsideLink: () => false,
      selectedText: () => '',
      openElements: () => [],
    };

    createPage({ win, doc, runtime: rt.runtime, dom, initialSettings: settings });

    // Reference model: { phase: 'clear' | 'optimistic' | 'confirmed', visible: boolean }
    let model = { phase: 'clear', visible: false };

    for (const step of steps) {
      if (step.op === 'dimAhead') {
        win.dispatch('click', {
          isTrusted: true, shiftKey: true, ctrlKey: false, altKey: false, metaKey: false,
          detail: 1, screenX: 10, screenY: 10,
        });
        if (dimEnabled && dimAmount > 0) {
          if (model.phase === 'clear') model = { phase: 'optimistic', visible: true };
          else model.visible = true;
        }
      } else if (step.op === 'msgDim') {
        rt.receive({ type: MSG.DIM, amount: step.amount });
        model = step.amount ? { phase: 'confirmed', visible: true } : { phase: 'clear', visible: false };
      } else if (step.op === 'focus') {
        win.dispatch('focus', { isTrusted: true });
        if (model.phase !== 'clear') model.visible = false;
      } else if (step.op === 'blur') {
        win.dispatch('blur', { isTrusted: true });
        if (model.phase !== 'clear') model.visible = true;
      } else if (step.op === 'pagehide') {
        win.dispatch('pagehide', {});
        model = { phase: 'clear', visible: false };
      } else if (step.op === 'workerStop') {
        rt.disconnectActivePorts();
        if (model.phase === 'optimistic') model = { phase: 'clear', visible: false };
      }

      assert.equal(Boolean(liveCover?.isConnected), model.phase !== 'clear');
      if (model.phase !== 'clear') {
        assert.equal(liveCover.style.get('display'), model.visible ? 'block' : 'none');
      }
      assert.equal(rt.ports.filter((p) => p.active).length, model.phase === 'optimistic' ? 1 : 0);
    }
  }, { name: 'dimmer-model', runs: 150 });
});

// --- page.js: in-popup ---

// Covers 5cbfe28, 20a99a6, ba9e9cb, 1914dc8 (Esc rules)
test('prop (5cbfe28, 20a99a6, ba9e9cb, 1914dc8): Esc closes popup iff every CLOSE-2 precondition holds', () => {
  const gen = arb.record({
    inPopup: arb.bool(),
    closeOnEsc: arb.bool(),
    cancelBubble: arb.bool(),
    defaultPrevented: arb.bool(),
    repeat: arb.bool(),
    isComposing: arb.bool(),
    fullscreen: arb.bool(),
    openKind: arb.pick(['none', 'select-picker', 'dialog-closed-by-page', 'dialog-ignores-esc']),
  });

  forAll(gen, (c) => {
    const win = createFakeWin();
    const timers = [];
    const clock = { setTimeout: (fn) => { timers.push(fn); return timers.length; }, clearTimeout() {} };
    win.MutationObserver = class { observe() {} disconnect() {} };

    const rt = createFakeRuntime();
    const settings = readSettings({ closeOnEsc: c.closeOnEsc });
    const doc = createStubDoc({ fullscreenElement: c.fullscreen ? {} : null });

    const el = c.openKind === 'select-picker'
      ? { isConnected: true, matches: (sel) => sel.includes('select') }
      : c.openKind === 'dialog-closed-by-page'
        ? { isConnected: true, open: true, matches(sel) { return sel.includes('dialog[open]') && this.open; } }
        : c.openKind === 'dialog-ignores-esc'
          ? { isConnected: true, matches: (sel) => sel.includes('dialog[open]') }
          : null;

    const dom = {
      originsHere: () => ['https://example.com'],
      openElements: () => (el ? [el] : []),
      linkIn: () => null,
      pathOf: () => [],
      targetUrl: () => undefined,
      selectedText: () => '',
    };

    createPage({ win, doc, runtime: rt.runtime, dom, clock, canDim: false, initialSettings: settings });
    if (c.inPopup) rt.receive({ type: MSG.IN_POPUP, inPopup: true, pinned: false });

    const event = {
      key: 'Escape',
      isTrusted: true,
      cancelBubble: c.cancelBubble,
      defaultPrevented: c.defaultPrevented,
      repeat: c.repeat,
      isComposing: c.isComposing,
      timeStamp: 100,
      composedPath: () => [{ matches: () => false }],
      getModifierState: () => false,
    };
    win.dispatch('keydown', event);
    if (c.openKind === 'dialog-closed-by-page') el.open = false;
    for (const fn of timers) fn();

    const shouldClose = c.inPopup && c.closeOnEsc && !c.cancelBubble && !c.defaultPrevented
      && !c.repeat && !c.isComposing && !c.fullscreen
      && c.openKind !== 'select-picker' && c.openKind !== 'dialog-closed-by-page';

    assert.equal(rt.sent.filter((m) => m.type === MSG.CLOSE_POPUP).length, shouldClose ? 1 : 0);
  }, { name: 'esc-prop', runs: 200 });
});

test('prop (388e7ed, 3aded0f, 6e117e5, 6e55cdf): link hijack obeys sandbox & retry cap; pin converges to single mark', () => {
  forAll(arb.record({
    isTop: arb.bool(),
    sandboxForbidsTop: arb.bool(),
    hasDownload: arb.bool(),
    isWeb: arb.bool(),
    asksNewTab: arb.bool(),
    fightCount: arb.int(0, 14),
    initialTarget: arb.pick(['_blank', 'unused-frame', null]),
  }), (c) => {
    const win = createFakeWin();
    win.top = c.isTop ? win : {};
    win.open = () => (c.sandboxForbidsTop ? null : {});
    const observers = [];
    win.MutationObserver = class {
      constructor(cb) { this.cb = cb; this.active = false; observers.push(this); }
      observe() { this.active = true; }
      disconnect() { this.active = false; }
    };

    const timers = [];
    const clock = { setTimeout: (fn) => { timers.push(fn); return timers.length; }, clearTimeout() {} };
    const attrs = new Map();
    if (c.initialTarget !== null) attrs.set('target', c.initialTarget);
    if (c.hasDownload) attrs.set('download', '');
    const link = {
      hasAttribute: (k) => attrs.has(k),
      getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
      setAttribute: (k, v) => attrs.set(k, v),
      removeAttribute: (k) => attrs.delete(k),
    };
    const dom = {
      originsHere: () => ['https://example.com'],
      openElements: () => [],
      pathOf: () => [link],
      linkIn: () => link,
      linkUrl: () => (c.isWeb ? 'https://popup.test/a' : 'mailto:a@b.test'),
      targetUrl: () => undefined,
      asksForNewTab: () => c.asksNewTab && attrs.get('target') !== '_top',
    };
    const rt = createFakeRuntime();
    createPage({
      win, doc: createStubDoc(), runtime: rt.runtime, dom, clock, canDim: false,
      initialSettings: readSettings({}),
    });
    rt.receive({ type: MSG.IN_POPUP, inPopup: true, pinned: false });

    win.dispatch('click', { isTrusted: true, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false });

    const obs = observers.at(-1);
    const eligible = !c.hasDownload && c.isWeb && c.asksNewTab && (c.isTop || !c.sandboxForbidsTop);
    if (!eligible) {
      assert.equal(link.getAttribute('target'), c.initialTarget);
    } else {
      assert.equal(link.getAttribute('target'), '_top');
      for (let i = 0; i < c.fightCount; i++) {
        link.setAttribute('target', '_blank');
        if (obs.active) obs.cb([]);
      }
      if (c.fightCount >= 10) {
        assert.equal(obs.active, false);
        assert.equal(link.getAttribute('target'), '_blank');
      } else {
        for (const fn of timers) fn();
        assert.equal(link.getAttribute('target'), c.fightCount > 0 ? '_blank' : c.initialTarget);
      }
    }
  }, { name: 'hijack-prop', runs: 150 });

  // Pinned PDF and HTML titles converge to a single pin mark and restore cleanly on unpin (6e55cdf).
  forAll(arb.record({
    isPdf: arb.bool(),
    initial: arb.pick(['Paper', 'Home', '']),
    titles: arb.array(arb.pick(['Paper', '📌 Paper', '(2) 📌 Paper', 'New title', '']), 1, 8),
  }), ({ isPdf, initial, titles }) => {
    const win = createFakeWin();
    let now = 1000;
    const observers = [];
    win.MutationObserver = class {
      constructor(cb) { this.cb = cb; this.active = false; observers.push(this); }
      observe() { this.active = true; }
      disconnect() { this.active = false; }
    };
    win.performance = { now: () => now, timeOrigin: 0 };

    const timers = new Map();
    let tid = 1;
    const clock = {
      setTimeout(fn) { const id = tid++; timers.set(id, fn); return id; },
      clearTimeout(id) { timers.delete(id); },
    };

    const doc = createStubDoc({
      title: isPdf ? '' : initial,
      contentType: isPdf ? 'application/pdf' : 'text/html',
    });
    const rt = createFakeRuntime();
    createPage({
      win, doc, runtime: rt.runtime,
      dom: { originsHere: () => ['https://example.com'], openElements: () => [], linkIn: () => null, pathOf: () => [] },
      clock, canDim: false, initialSettings: readSettings({}),
    });

    if (isPdf) rt.receive({ type: MSG.TITLE, title: initial || 'file.pdf' });
    rt.receive({ type: MSG.IN_POPUP, inPopup: true, pinned: true });
    const titleObs = observers[0];

    for (const nextTitle of titles) {
      now += 150;
      if (isPdf) {
        rt.receive({ type: MSG.TITLE, title: nextTitle });
      } else {
        doc.title = nextTitle;
        if (titleObs.active) titleObs.cb([]);
      }
      for (const [id, fn] of [...timers]) { timers.delete(id); fn(); }
      assert.ok(doc.title.startsWith('📌'));
      assert.equal(doc.title.split('📌').length - 1, 1);
    }

    rt.receive({ type: MSG.IN_POPUP, inPopup: true, pinned: false });
    assert.equal(doc.title.includes('📌'), false);
  }, { name: 'pin-title-prop', runs: 100 });
});

// --- options.js ---

// Covers 115fa25 (report failed save) and 53cffcb (coalesce held numeric edits into one write)
test('prop (115fa25, 53cffcb): debounced edits coalesce, failed writes report errors, and final state matches last good write', async () => {
  const opGen = arb.oneOf(
    arb.record({ kind: () => 'debounced', key: arb.pick(['defaultWidth', 'defaultHeight']), val: arb.int(200, 1800) }),
    arb.record({ kind: () => 'immediate', key: arb.pick(['autoClose', 'dim']), val: arb.bool(), fail: arb.bool() }),
    arb.record({ kind: () => 'flush', fail: arb.bool() }),
  );

  await forAllAsync(arb.array(opGen, 1, 15), async (ops) => {
    const syncData = {};
    let failNext = false;
    let writeCount = 0;
    const storage = {
      sync: {
        async get() { return structuredClone(syncData); },
        async set(values) {
          writeCount++;
          if (failNext) {
            failNext = false;
            throw new Error('quota');
          }
          Object.assign(syncData, structuredClone(values));
        },
      },
      local: { async get() { return {}; }, async set() {} },
    };

    let scheduled;
    const messages = {};
    const options = createOptions({
      storage,
      locks: { request: (_n, fn) => fn() },
      clock: { setTimeout: (fn) => { scheduled = fn; return 1; }, clearTimeout: () => { scheduled = undefined; } },
      view: { setMessage(kind, text) { messages[kind] = text; } },
    });

    const expected = {};
    let pendingModel = {};
    let expectedWrites = 0;

    for (const op of ops) {
      if (op.kind === 'debounced') {
        options.setSetting(op.key, op.val, { debounceMs: 500 });
        pendingModel[op.key] = op.val;
        assert.equal(options.isUnsaved(op.key), true);
      } else if (op.kind === 'immediate') {
        pendingModel[op.key] = op.val;
        failNext = op.fail;
        expectedWrites++;
        const res = await options.setSetting(op.key, op.val);
        if (op.fail) {
          assert.equal(res.failed, true);
          assert.match(messages.save, /^The change is not saved:/);
        } else {
          Object.assign(expected, pendingModel);
          assert.equal(messages.save, '');
        }
        pendingModel = {};
      } else {
        const hadPending = Object.keys(pendingModel).length > 0;
        failNext = hadPending && op.fail;
        if (hadPending) expectedWrites++;
        const res = await options.flush();
        if (hadPending && op.fail) assert.equal(res.failed, true);
        else if (hadPending) Object.assign(expected, pendingModel);
        pendingModel = {};
      }
    }

    if (scheduled) {
      expectedWrites++;
      await options.flush();
      Object.assign(expected, pendingModel);
      pendingModel = {};
    }

    assert.equal(writeCount, expectedWrites);
    assert.deepEqual(syncData, expected);
    for (const key of ['defaultWidth', 'defaultHeight', 'autoClose', 'dim']) {
      assert.equal(options.isUnsaved(key), false);
    }
  }, { name: 'options-prop', runs: 80 });
});
