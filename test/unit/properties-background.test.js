const { test } = require('node:test');
const assert = require('node:assert/strict');
const { arb, forAllAsync } = require('./prop.js');
const { createBackground } = require('../../extension/lib/background.js');
const { MSG } = require('../../extension/lib/protocol.js');

function createFakeHost(overrides = {}) {
  let now = 10_000;
  let nextWinId = 100;
  let nextTabId = 200;
  const lockChains = new Map();

  const locks = {
    request(name, task) {
      const prev = lockChains.get(name) ?? Promise.resolve();
      const next = prev.then(() => task());
      lockChains.set(name, next.catch(() => {}));
      return next;
    },
  };

  function makeStorage(onChanged) {
    const data = {};
    return {
      data,
      async get(keys) {
        if (keys === undefined) return structuredClone(data);
        if (typeof keys === 'string') return keys in data ? { [keys]: structuredClone(data[keys]) } : {};
        const out = {};
        for (const [k, fallback] of Object.entries(keys)) {
          out[k] = k in data ? structuredClone(data[k]) : structuredClone(fallback);
        }
        return out;
      },
      async set(items) {
        const changes = {};
        for (const [k, v] of Object.entries(items)) {
          changes[k] = { oldValue: structuredClone(data[k]), newValue: structuredClone(v) };
          data[k] = structuredClone(v);
        }
        await onChanged?.(changes);
      },
      async remove(key) {
        const oldValue = structuredClone(data[key]);
        delete data[key];
        onChanged?.({ [key]: { oldValue, newValue: undefined } });
      },
    };
  }

  let bg;
  const storage = {
    sync: makeStorage((changes) => bg?.onSyncStorageChanged(changes)),
    local: makeStorage(),
    session: makeStorage((changes) => bg?.onSessionStorageChanged(changes)),
  };

  const winMap = new Map([[1, { id: 1, type: 'normal', incognito: false, state: 'normal', left: 0, top: 0, width: 1200, height: 900 }]]);
  const tabMap = new Map([[10, { id: 10, windowId: 1, url: 'https://source.test/', active: true, pinned: false, incognito: false, status: 'complete', title: 'Source', audible: false }]]);
  let lastFocusedId = 1;
  const displays = [{ isPrimary: true, bounds: { left: 0, top: 0, width: 1920, height: 1080 }, workArea: { left: 0, top: 0, width: 1920, height: 1080 } }];
  const menuItems = new Map();
  const sent = [];
  const badge = new Map();
  let incognitoAllowed = false;

  const tabs = {
    async get(id) {
      if (!tabMap.has(id)) throw new Error(`No tab ${id}`);
      return structuredClone(tabMap.get(id));
    },
    async query(filter = {}) {
      return [...tabMap.values()].filter((t) => {
        if (filter.windowId !== undefined && t.windowId !== filter.windowId) return false;
        if (filter.active !== undefined && t.active !== filter.active) return false;
        if (filter.windowType !== undefined && winMap.get(t.windowId)?.type !== filter.windowType) return false;
        if (filter.lastFocusedWindow && t.windowId !== lastFocusedId) return false;
        return true;
      }).map((t) => structuredClone(t));
    },
    async update(id, props) {
      const tab = tabMap.get(id);
      if (!tab) throw new Error(`No tab ${id}`);
      if (props.active) {
        for (const other of tabMap.values()) {
          if (other.windowId === tab.windowId) other.active = other.id === id;
        }
      }
      Object.assign(tab, props);
      return structuredClone(tab);
    },
    async move(id, { windowId }) {
      const tab = tabMap.get(id);
      if (!tab) throw new Error(`No tab ${id}`);
      const oldWin = tab.windowId;
      tab.windowId = windowId;
      if (![...tabMap.values()].some((t) => t.windowId === oldWin)) winMap.delete(oldWin);
      return structuredClone(tab);
    },
    async duplicate(id) {
      const orig = tabMap.get(id);
      const dup = { ...structuredClone(orig), id: ++nextTabId };
      tabMap.set(dup.id, dup);
      return structuredClone(dup);
    },
    async sendMessage(tabId, message, options) {
      sent.push({ tabId, message, options });
      return undefined;
    },
  };

  const windows = {
    WINDOW_ID_NONE: -1,
    async get(id) {
      if (!winMap.has(id)) throw new Error(`No window ${id}`);
      const win = structuredClone(winMap.get(id));
      win.tabs = [...tabMap.values()].filter((t) => t.windowId === id).map((t) => structuredClone(t));
      return win;
    },
    async getAll({ populate, windowTypes } = {}) {
      return [...winMap.values()]
        .filter((w) => !windowTypes || windowTypes.includes(w.type))
        .map((w) => {
          const copy = structuredClone(w);
          if (populate) copy.tabs = [...tabMap.values()].filter((t) => t.windowId === w.id).map((t) => structuredClone(t));
          return copy;
        });
    },
    async getLastFocused({ windowTypes } = {}) {
      const candidate = winMap.get(lastFocusedId);
      if (candidate && (!windowTypes || windowTypes.includes(candidate.type))) return windows.get(candidate.id);
      const fallback = [...winMap.values()].find((w) => !windowTypes || windowTypes.includes(w.type));
      if (!fallback) throw new Error('No window');
      return windows.get(fallback.id);
    },
    async create(opts) {
      const id = ++nextWinId;
      const win = {
        id,
        type: opts.type ?? 'normal',
        incognito: Boolean(opts.incognito),
        state: 'normal',
        left: opts.left ?? 0,
        top: opts.top ?? 0,
        width: opts.width ?? 1200,
        height: opts.height ?? 900,
      };
      winMap.set(id, win);
      let tab;
      if (opts.tabId !== undefined) {
        tab = tabMap.get(opts.tabId);
        const oldWin = tab.windowId;
        tab.windowId = id;
        tab.pinned = false;
        if (![...tabMap.values()].some((t) => t.windowId === oldWin)) winMap.delete(oldWin);
      } else {
        tab = { id: ++nextTabId, windowId: id, url: opts.url ?? '', active: true, pinned: false, incognito: win.incognito, status: 'complete', title: '', audible: false };
        tabMap.set(tab.id, tab);
      }
      lastFocusedId = id;
      return { ...structuredClone(win), tabs: [structuredClone(tab)] };
    },
    async update(id, props) {
      const win = winMap.get(id);
      if (!win) throw new Error(`No window ${id}`);
      Object.assign(win, props);
      if (props.focused) lastFocusedId = id;
      return structuredClone(win);
    },
    async remove(id) {
      if (!winMap.has(id)) return;
      const winTabs = [...tabMap.values()].filter((t) => t.windowId === id);
      for (const t of winTabs) {
        tabMap.delete(t.id);
        await bg.onTabRemoved(t.id, { windowId: id });
      }
      winMap.delete(id);
      await bg.onWindowRemoved(id);
    },
  };

  const contextMenus = {
    async removeAll() { menuItems.clear(); },
    create(item) { menuItems.set(item.id, structuredClone(item)); return item.id; },
    async update(id, changes) {
      if (!menuItems.has(id)) throw new Error(`Missing item ${id}`);
      menuItems.set(id, { ...menuItems.get(id), ...changes });
    },
    async remove(id) {
      if (!menuItems.has(id)) throw new Error(`Missing item ${id}`);
      menuItems.delete(id);
    },
  };

  const action = {
    async setBadgeText({ tabId, text }) { badge.set(tabId, { ...(badge.get(tabId) ?? {}), text }); },
    async setTitle({ tabId, title }) { badge.set(tabId, { ...(badge.get(tabId) ?? {}), title }); },
  };

  const host = {
    windows,
    tabs,
    display: { getInfo: async () => structuredClone(displays) },
    storage,
    contextMenus,
    action,
    runtime: { openOptionsPage: async () => {}, getURL: (p) => `chrome-extension://ext/${p}` },
    extension: { isAllowedIncognitoAccess: async () => incognitoAllowed },
    locks,
    clock: { now: () => now, setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 2)), clearTimeout: (id) => clearTimeout(id) },
    ...overrides,
  };

  bg = createBackground(host);
  return {
    bg, host, winMap, tabMap, menuItems, sent, badge,
    get lastFocusedId() { return lastFocusedId; },
    set lastFocusedId(v) { lastFocusedId = v; },
    setIncognitoAllowed(v) { incognitoAllowed = v; },
    advance(ms) { now += ms; },
    dimsFor(tabId) {
      return sent.filter((s) => s.tabId === tabId && s.message.type === MSG.DIM).map((s) => s.message.amount);
    },
  };
}

// Covers ad63904: open a popup for a site named like an object property
test('prop (ad63904): Object.prototype property hostnames never poison per-site size lookup', async () => {
  await forAllAsync(arb.record({
    host: arb.pick(arb.protoKeys),
    defaultWidth: arb.int(400, 1400),
    defaultHeight: arb.int(400, 1000),
  }), async ({ host, defaultWidth, defaultHeight }) => {
    const f = createFakeHost();
    await f.host.storage.sync.set({ rememberSize: 'site', defaultWidth, defaultHeight });
    await f.bg.onMessage({ type: MSG.OPEN, url: `https://${host}/page` }, { tab: f.tabMap.get(10) });
    const [popup] = Object.values(f.host.storage.session.data.popups);
    assert.equal(popup.width, defaultWidth);
    assert.equal(popup.height, defaultHeight);
  }, { name: 'proto-host', runs: 25 });
});

// Covers 43310be: pin a tab again when it comes back from a popup
test('prop (43310be): tab -> page popup -> promote round-trips pinned state when moving the live tab', async () => {
  await forAllAsync(arb.record({
    initiallyPinned: arb.bool(),
    duplicatePage: arb.bool(),
  }), async ({ initiallyPinned, duplicatePage }) => {
    const f = createFakeHost();
    f.tabMap.set(11, { id: 11, windowId: 1, url: 'https://keep.test/', active: false, pinned: false, incognito: false, status: 'complete', title: 'Keep' });
    f.tabMap.get(10).pinned = initiallyPinned;
    await f.host.storage.sync.set({ duplicatePage });

    await f.bg.onMessage({ type: MSG.HOTKEY_TOGGLE }, { tab: structuredClone(f.tabMap.get(10)) });
    const [popup] = Object.values(f.host.storage.session.data.popups);
    await f.bg.onMessage({ type: MSG.HOTKEY_TOGGLE }, { tab: structuredClone(f.tabMap.get(popup.tabId)) });

    assert.deepEqual(f.host.storage.session.data.popups, {});
    if (!duplicatePage) assert.equal(f.tabMap.get(10).pinned, initiallyPinned);
    else assert.equal(f.tabMap.get(popup.tabId).pinned, false);
  }, { name: 'pin-roundtrip', runs: 20 });
});

// Covers a97fa48 (promote beside incognito) and 5548944 (no normal window open)
test('prop (a97fa48, 5548944): promote respects incognito isolation and picks source -> last focused -> new window', async () => {
  const gen = arb.record({
    popupIncognito: arb.bool(),
    sourceStillOpen: arb.bool(),
    extraNormalCount: arb.int(0, 2),
    extraIncognitoCount: arb.int(0, 2),
  });

  await forAllAsync(gen, async ({ popupIncognito, sourceStillOpen, extraNormalCount, extraIncognitoCount }) => {
    const f = createFakeHost();
    // Create source window matching popupIncognito.
    const sourceWinId = popupIncognito ? 2 : 1;
    if (popupIncognito) {
      f.winMap.set(2, { id: 2, type: 'normal', incognito: true, state: 'normal', left: 0, top: 0, width: 1200, height: 900 });
      f.tabMap.set(20, { id: 20, windowId: 2, url: 'https://incog.test/', active: true, pinned: false, incognito: true, status: 'complete', title: 'I' });
    }
    const sourceTab = f.tabMap.get(popupIncognito ? 20 : 10);

    const otherMatching = [];
    let wid = 30;
    for (let i = 0; i < extraNormalCount; i++) {
      const id = wid++;
      f.winMap.set(id, { id, type: 'normal', incognito: false, state: 'normal', left: 0, top: 0, width: 1000, height: 800 });
      f.tabMap.set(id * 10, { id: id * 10, windowId: id, url: 'https://n.test/', active: true, pinned: false, incognito: false, status: 'complete', title: 'N' });
      if (!popupIncognito) otherMatching.push(id);
    }
    for (let i = 0; i < extraIncognitoCount; i++) {
      const id = wid++;
      f.winMap.set(id, { id, type: 'normal', incognito: true, state: 'normal', left: 0, top: 0, width: 1000, height: 800 });
      f.tabMap.set(id * 10, { id: id * 10, windowId: id, url: 'https://i.test/', active: true, pinned: false, incognito: true, status: 'complete', title: 'I' });
      if (popupIncognito) otherMatching.push(id);
    }

    await f.host.storage.sync.set({ autoClose: false });
    await f.bg.onMessage({ type: MSG.OPEN, url: 'https://pop.test/' }, { tab: structuredClone(sourceTab) });
    const [popupIdStr, popup] = Object.entries(f.host.storage.session.data.popups)[0];

    // Record focus order on other matching windows.
    for (const id of otherMatching) await f.bg.onWindowFocusChanged(id);
    if (!sourceStillOpen) {
      f.winMap.delete(sourceWinId);
      for (const [tid, t] of [...f.tabMap]) if (t.windowId === sourceWinId) f.tabMap.delete(tid);
      await f.bg.onWindowRemoved(sourceWinId);
    }

    await f.bg.onMessage({ type: MSG.HOTKEY_TOGGLE }, { tab: structuredClone(f.tabMap.get(popup.tabId)) });

    const movedTab = f.tabMap.get(popup.tabId);
    const destWin = f.winMap.get(movedTab.windowId);
    assert.equal(destWin.type, 'normal');
    assert.equal(destWin.incognito, popupIncognito);
    if (sourceStillOpen) assert.equal(destWin.id, sourceWinId);
    else if (otherMatching.length) assert.equal(destWin.id, otherMatching.at(-1));
    assert.equal(popupIdStr in f.host.storage.session.data.popups, false);
  }, { name: 'promote-home', runs: 40 });
});

// Covers 9d5e529 (app windows), c610e88 (close without waiting for dim), CLOSE-1, CLOSE-3, CLOSE-4
test('prop (9d5e529, c610e88, CLOSE-1/3/4): focus auto-closes exactly eligible link popups and ignores non-normal windows', async () => {
  const popupSpec = arb.record({
    kind: arb.pick(['link', 'page']),
    pinned: arb.bool(),
    minimized: arb.bool(),
    audible: arb.bool(),
    foreign: arb.bool(),
  });

  await forAllAsync(arb.record({
    autoClose: arb.bool(),
    keepAudible: arb.bool(),
    focusedType: arb.pick(['normal', 'app', 'panel', 'devtools', 'popup']),
    specs: arb.array(popupSpec, 1, 5),
  }), async ({ autoClose, keepAudible, focusedType, specs }) => {
    const f = createFakeHost();
    await f.host.storage.sync.set({ autoClose, keepAudible });

    // Create a second window to focus if focusedType !== 'normal'.
    let focusId = 1;
    if (focusedType !== 'normal') {
      focusId = 50;
      f.winMap.set(50, { id: 50, type: focusedType, incognito: false, state: 'normal', left: 0, top: 0, width: 500, height: 500 });
    }

    const expectedSurvive = new Set();
    let fid = 900;
    for (const s of specs) {
      if (s.foreign) {
        const id = fid++;
        f.winMap.set(id, { id, type: 'popup', incognito: false, state: s.minimized ? 'minimized' : 'normal', left: 0, top: 0, width: 400, height: 400 });
        f.tabMap.set(id * 10, { id: id * 10, windowId: id, url: 'https://foreign.test/', active: true, pinned: false, incognito: false, status: 'complete', audible: s.audible });
        expectedSurvive.add(id);
        continue;
      }
      await f.bg.onMessage({ type: MSG.OPEN, url: 'https://item.test/' }, { tab: f.tabMap.get(10) });
      const id = Math.max(...Object.keys(f.host.storage.session.data.popups).map(Number));
      f.host.storage.session.data.popups[id].kind = s.kind;
      f.host.storage.session.data.popups[id].pinned = s.pinned;
      if (s.minimized) f.winMap.get(id).state = 'minimized';
      f.tabMap.get(f.host.storage.session.data.popups[id].tabId).audible = s.audible;

      const closed = focusedType === 'normal' && autoClose && s.kind === 'link'
        && !s.pinned && !s.minimized && !(keepAudible && s.audible);
      if (!closed) expectedSurvive.add(id);
    }

    f.advance(2000);
    await f.bg.onWindowFocusChanged(focusId);

    const remainingPopups = new Set([...f.winMap.values()].filter((w) => w.type === 'popup' && w.id !== 50).map((w) => w.id));
    assert.deepEqual(remainingPopups, expectedSurvive);
  }, { name: 'auto-close-prop', runs: 60 });
});

// Covers 4e26b51 (middle click keeps dim), 3ce7f89 (refocus opener), acbc191 (user new window),
// bd7c1bb (closing child keeps parent), 1668a0c (tab gone at once), 827dfef (tab while closing)
test('prop (4e26b51, 3ce7f89, acbc191, bd7c1bb, 1668a0c): tabs created from popups follow OPEN-4 and preserve dimming/focus', async () => {
  const gen = arb.record({
    scenario: arb.pick(['bg-tab', 'fg-script-tab', 'user-new-window', 'tab-gone-at-once']),
  });

  await forAllAsync(gen, async ({ scenario }) => {
    const f = createFakeHost();
    await f.bg.onMessage({ type: MSG.OPEN, url: 'https://parent.test/' }, { tab: f.tabMap.get(10) });
    const parentId = Number(Object.keys(f.host.storage.session.data.popups)[0]);
    const openerTabId = f.host.storage.session.data.popups[parentId].tabId;
    await f.bg.onWindowFocusChanged(parentId);
    f.sent.length = 0;

    const newTab = {
      id: 777,
      windowId: 1,
      index: scenario === 'user-new-window' ? 0 : 1,
      active: scenario !== 'bg-tab',
      openerTabId,
      status: scenario === 'user-new-window' ? 'loading' : 'complete',
      incognito: false,
      url: 'https://child.test/',
      audible: false,
    };
    if (scenario !== 'tab-gone-at-once') f.tabMap.set(newTab.id, newTab);

    await f.bg.onTabCreated(newTab);

    if (scenario === 'bg-tab') {
      // Stays in normal window; first focus within 1s keeps parent open, keeps source dim, refocuses parent.
      assert.equal(f.tabMap.get(777).windowId, 1);
      f.advance(100);
      await f.bg.onWindowFocusChanged(1);
      assert.ok(parentId in f.host.storage.session.data.popups);
      assert.equal(f.host.storage.session.data.popups[parentId].dimmedTabId, 10);
      assert.equal(f.lastFocusedId, parentId);
    } else if (scenario === 'user-new-window') {
      // Left alone in normal window; focus stays on normal window (does not yank back).
      assert.equal(f.tabMap.get(777).windowId, 1);
      f.lastFocusedId = 1;
      f.advance(100);
      await f.bg.onWindowFocusChanged(1);
      assert.equal(f.lastFocusedId, 1);
    } else if (scenario === 'tab-gone-at-once') {
      // Parent survives immediate focus within 1s.
      f.advance(100);
      await f.bg.onWindowFocusChanged(1);
      assert.ok(parentId in f.host.storage.session.data.popups);
    } else if (scenario === 'fg-script-tab') {
      // Becomes a child link popup; closing child keeps parent open (bd7c1bb).
      const childId = Number(Object.keys(f.host.storage.session.data.popups).find((id) => Number(id) !== parentId));
      assert.ok(childId);
      await f.host.windows.remove(childId);
      assert.ok(parentId in f.host.storage.session.data.popups);
    }
  }, { name: 'tab-from-popup-prop', runs: 40 });
});

// Covers 634a292 (dim ends when source tab moved to another window) and bf20c20 (live dim settings update)
test('prop (634a292, bf20c20): live dim changes re-dim active source tabs and focusing moved source tab ends dim', async () => {
  await forAllAsync(arb.record({
    newDim: arb.bool(),
    newAmount: arb.int(0, 100),
    moveSourceTab: arb.bool(),
  }), async ({ newDim, newAmount, moveSourceTab }) => {
    const f = createFakeHost();
    await f.host.storage.sync.set({ autoClose: false });
    await f.bg.onMessage({ type: MSG.OPEN, url: 'https://pop.test/' }, { tab: f.tabMap.get(10) });
    f.sent.length = 0;

    // Live dim setting change updates currently dimmed source tab.
    await f.host.storage.sync.set({ dim: newDim, dimAmount: newAmount });
    assert.equal(f.dimsFor(10).at(-1), newDim ? newAmount : 0);

    let focusWinId = 1;
    if (moveSourceTab) {
      focusWinId = 42;
      f.winMap.set(42, { id: 42, type: 'normal', incognito: false, state: 'normal', left: 0, top: 0, width: 1000, height: 800 });
      f.tabMap.get(10).windowId = 42;
    }

    f.advance(2000);
    await f.bg.onWindowFocusChanged(focusWinId);
    const [popup] = Object.values(f.host.storage.session.data.popups);
    assert.equal(popup.dimmedTabId, undefined);
    assert.equal(f.dimsFor(10).at(-1), 0);
  }, { name: 'dim-sync-and-moved-tab', runs: 30 });
});

// Covers f683135 (download/no-page popup) and 848df56 (promote on maximize after settle)
test('prop (f683135, 848df56): empty download popup redirects to no-page and is not reopenable; maximize promotes iff enabled', async () => {
  await forAllAsync(arb.record({
    promoteOnMaximize: arb.bool(),
    isDownload: arb.bool(),
  }), async ({ promoteOnMaximize, isDownload }) => {
    const f = createFakeHost();
    await f.host.storage.sync.set({ promoteOnMaximize });

    if (isDownload) {
      const origCreate = f.host.windows.create;
      f.host.windows.create = async (opts) => {
        const res = await origCreate(opts);
        // Simulate browser leaving download popup tab empty & complete.
        f.tabMap.get(res.tabs[0].id).url = '';
        f.tabMap.get(res.tabs[0].id).status = 'complete';
        return res;
      };
      await f.bg.onMessage({ type: MSG.OPEN, url: 'https://dl.test/file.zip' }, { tab: f.tabMap.get(10) });
      // Wait for showIfNoPage to redirect the empty tab and rememberUrl to clear its reopen URL.
      await new Promise((r) => setTimeout(r, 20));
      const [popupIdStr, popup] = Object.entries(f.host.storage.session.data.popups)[0];
      assert.equal(f.tabMap.get(popup.tabId).url, 'chrome-extension://ext/no-page.html');
      await f.bg.onTabUpdated(popup.tabId, { url: 'chrome-extension://ext/no-page.html' }, f.tabMap.get(popup.tabId));
      await f.host.windows.remove(Number(popupIdStr));
      assert.deepEqual(f.host.storage.session.data.closedPopups ?? [], []);
      return;
    }

    await f.bg.onMessage({ type: MSG.OPEN, url: 'https://max.test/' }, { tab: f.tabMap.get(10) });
    const [popupIdStr, popup] = Object.entries(f.host.storage.session.data.popups)[0];
    const popupId = Number(popupIdStr);
    // Bounds arrive while state is still 'normal', then window becomes 'maximized' before settle completes.
    const boundsEvent = { id: popupId, type: 'popup', state: 'normal', left: 0, top: 0, width: 1920, height: 1080 };
    f.winMap.get(popupId).state = 'maximized';
    f.winMap.get(popupId).width = 1920;
    f.winMap.get(popupId).height = 1080;
    await f.bg.onWindowBoundsChanged(boundsEvent);

    assert.equal(popupIdStr in f.host.storage.session.data.popups, !promoteOnMaximize);
    assert.equal(f.host.storage.local.data.siteSizes, undefined);
    if (promoteOnMaximize) assert.equal(f.tabMap.get(popup.tabId).windowId, 1);
  }, { name: 'download-and-maximize', runs: 25 });
});

// Covers 9682893 (menu items that fit), b794450 (openPage near menu), c3d1df9 (PDF tab.id < 0),
// bf3445d (non-web image link error), bdff324 & 63b79b3 (clear badge on working click)
test('prop (9682893, b794450, c3d1df9, bf3445d, bdff324, 63b79b3): context menu items and toolbar badge match window & link state', async () => {
  await forAllAsync(arb.record({
    contextMenu: arb.bool(),
    incognitoItem: arb.bool(),
    engineCount: arb.int(0, 3),
    windowKind: arb.pick(['normal', 'incognito-normal', 'own-popup', 'foreign-popup']),
    linkUrl: arb.oneOf(arb.webUrl(), arb.nonWebUrl()),
    fromPdfViewer: arb.bool(),
  }), async ({ contextMenu, incognitoItem, engineCount, windowKind, linkUrl, fromPdfViewer }) => {
    const f = createFakeHost();
    const engines = Array.from({ length: engineCount }, (_, i) => ({ name: `E${i}`, url: `https://e${i}.test/?q=%s` }));
    await f.host.storage.sync.set({ contextMenu, incognitoItem, engines });
    await f.bg.onInstalled();

    let winId = 1;
    if (windowKind === 'incognito-normal') {
      winId = 2;
      f.winMap.set(2, { id: 2, type: 'normal', incognito: true, state: 'normal', left: 0, top: 0, width: 1000, height: 800 });
      f.tabMap.set(20, { id: 20, windowId: 2, url: 'https://i.test/', active: true, pinned: false, incognito: true, status: 'complete' });
    } else if (windowKind === 'own-popup') {
      await f.bg.onMessage({ type: MSG.OPEN, url: 'https://p.test/' }, { tab: f.tabMap.get(10) });
      winId = Number(Object.keys(f.host.storage.session.data.popups)[0]);
    } else if (windowKind === 'foreign-popup') {
      winId = 3;
      f.winMap.set(3, { id: 3, type: 'popup', incognito: false, state: 'normal', left: 0, top: 0, width: 400, height: 400 });
    }

    f.lastFocusedId = winId;
    await f.bg.onWindowFocusChanged(winId);

    if (!contextMenu) {
      assert.equal(f.menuItems.size, 0);
    } else {
      assert.equal(f.menuItems.has('openIncognito'), incognitoItem && windowKind !== 'incognito-normal');
      assert.equal(f.menuItems.has('openPage'), windowKind === 'normal' || windowKind === 'incognito-normal');
      assert.equal(f.menuItems.has('promote'), windowKind === 'own-popup');
      assert.equal(f.menuItems.has('pin'), windowKind === 'own-popup');
      assert.equal(f.menuItems.has('search'), engineCount > 1);
    }

    // openTarget on linkUrl (with valid srcUrl) from normal tab or PDF viewer (tab.id = -1) sets/clears badge properly.
    f.lastFocusedId = 1;
    const clickedTab = fromPdfViewer ? { id: -1 } : f.tabMap.get(10);
    await f.bg.onContextMenuClicked({ menuItemId: 'openTarget', linkUrl, srcUrl: 'https://img.test/a.png' }, clickedTab);
    const isWeb = /^https?:\/\//.test(linkUrl);
    assert.equal(f.badge.get(10)?.text, isWeb ? '' : '!');

    // Any subsequent working toolbar click clears the badge (bdff324, 63b79b3).
    await f.host.storage.sync.set({ toolbarIcon: 'options' });
    await f.bg.onActionClicked(f.tabMap.get(10));
    assert.equal(f.badge.get(10)?.text, '');
  }, { name: 'menu-and-badge-prop', runs: 60 });
});

const TRACKING_PARAMS = [
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'UTM_CONTENT',
  'fbclid', 'gclid', 'gclsrc', 'gbraid', 'wbraid', 'dclid', 'msclkid',
  'yclid', 'ttclid', 'twclid', 'igshid', 'igsh', 'mc_cid', 'mc_eid',
  'mkt_tok', '_hsenc', '_hsmi', 'vero_id', 'oly_anon_id', 'oly_enc_id', '_openstat',
];

// Covers 1c9a74d: show & and %s of an engine name in the context menu
test('prop (1c9a74d): context menu engine titles escape every & and %s losslessly', async () => {
  const token = arb.pick(['&', '&&', '%s', '%S', '%%', 'Q&A', 'Find %s', ' ', 'a', '1', '📌']);
  await forAllAsync(arb.array(token, 1, 10), async (tokens) => {
    const name = tokens.join('');
    if (!name.trim()) return;
    const f = createFakeHost();
    await f.host.storage.sync.set({
      engines: [
        { name, url: 'https://a.test/?q=%s' },
        { name: 'Second', url: 'https://b.test/?q=%s' },
      ],
    });
    const title = f.menuItems.get('engine-0').title;
    assert.equal(title.includes('%s'), false);
    assert.equal(title.replaceAll('\u{2060}', '').replaceAll('&&', '&'), name);
  }, { name: 'menu-title-prop', runs: 60 });
});

// Covers OPEN-5: stripTracking removes tracking params, preserves raw encoding of others, and is idempotent
test('prop (OPEN-5): stripTracking removes tracking params, preserves raw encoding, and is idempotent', async () => {
  const safeKey = arb.pick(['q', 'page', 'id', 'sort', 'ref', 'utm', 'fb', 'a']);
  const rawVal = arb.pick(['a%20b', 'a+b', '100%25', 'x=y', '', 'foo']);
  const gen = arb.record({
    base: arb.webUrl(),
    params: arb.array(arb.oneOf(
      arb.record({ tracking: () => true, k: arb.pick(TRACKING_PARAMS), v: rawVal }),
      arb.record({ tracking: () => false, k: safeKey, v: rawVal }),
    ), 0, 8),
    hash: arb.pick(['', '#top', '#utm_source=keep']),
  });
  await forAllAsync(gen, async ({ base, params, hash }) => {
    const f = createFakeHost();
    await f.host.storage.sync.set({ stripTracking: true });
    const query = params.map(({ k, v }) => `${k}=${v}`).join('&');
    const url = `${base}${query ? `?${query}` : ''}${hash}`;
    const expectedQuery = params.filter((p) => !p.tracking).map(({ k, v }) => `${k}=${v}`).join('&');
    const expected = `${base}${expectedQuery ? `?${expectedQuery}` : ''}${hash}`;

    await f.bg.onMessage({ type: MSG.OPEN, url }, { tab: f.tabMap.get(10) });
    const [first] = [...f.winMap.values()].filter((w) => w.type === 'popup');
    const openedUrl = [...f.tabMap.values()].find((t) => t.windowId === first.id).url;
    assert.equal(openedUrl, expected);

    // Opening the already-cleaned URL again is idempotent.
    await f.bg.onMessage({ type: MSG.OPEN, url: openedUrl }, { tab: f.tabMap.get(10) });
    const second = [...f.winMap.values()].filter((w) => w.type === 'popup').at(-1);
    assert.equal([...f.tabMap.values()].find((t) => t.windowId === second.id).url, expected);
  }, { name: 'strip-tracking-prop', runs: 60 });
});
