const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createBackground } = require('../../extension/lib/background.js');
const { MSG } = require('../../extension/lib/protocol.js');

// Deterministic in-memory browser host for createBackground().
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
        await onChanged?.({ [key]: { oldValue, newValue: undefined } });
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
  const tabMap = new Map([[10, { id: 10, windowId: 1, url: 'https://source.test/', active: true, pinned: false, incognito: false, status: 'complete', title: 'Source' }]]);
  let lastFocusedId = 1;
  let displays = [{ isPrimary: true, bounds: { left: 0, top: 0, width: 1920, height: 1080 }, workArea: { left: 0, top: 0, width: 1920, height: 1080 } }];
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
        tab = { id: ++nextTabId, windowId: id, url: opts.url ?? '', active: true, pinned: false, incognito: win.incognito, status: 'complete', title: '' };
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
    clock: { now: () => now, setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 5)), clearTimeout: (id) => clearTimeout(id) },
    ...overrides,
  };

  bg = createBackground(host);

  return {
    bg,
    host,
    winMap,
    tabMap,
    menuItems,
    sent,
    badge,
    get lastFocusedId() { return lastFocusedId; },
    set lastFocusedId(v) { lastFocusedId = v; },
    setDisplays(d) { displays = d; },
    setIncognitoAllowed(v) { incognitoAllowed = v; },
    advance(ms) { now += ms; },
    restartWorker() {
      bg = createBackground(host);
      return bg;
    },
    openPopups() {
      return [...winMap.values()]
        .filter((w) => w.type === 'popup')
        .map((w) => ({ ...w, tab: [...tabMap.values()].find((t) => t.windowId === w.id) }));
    },
    dimsFor(tabId) {
      return sent.filter((s) => s.tabId === tabId && s.message.type === MSG.DIM).map((s) => s.message.amount);
    },
    itemsFor(context) {
      return [...menuItems.values()]
        .filter(({ contexts }) => contexts.includes(context))
        .map(({ title, parentId }) => (parentId ? `${parentId} > ${title}` : title));
    },
  };
}

test('ACT-4: openFromPage failure clears dim when no other popup dims the tab, and keeps dim when another does', async () => {
  const f = createFakeHost();
  const origCreate = f.host.windows.create;
  f.host.windows.create = async () => { throw new Error('no window'); };

  await assert.rejects(f.bg.onMessage({ type: MSG.OPEN, url: 'https://a.test/' }, { tab: f.tabMap.get(10) }), /no window/);
  assert.deepEqual(f.dimsFor(10), [0]);

  // Open one real popup, then fail a second one from the same tab.
  f.host.windows.create = origCreate;
  await f.bg.onMessage({ type: MSG.OPEN, url: 'https://a.test/' }, { tab: f.tabMap.get(10) });
  f.sent.length = 0;

  f.host.windows.create = async () => { throw new Error('no window'); };
  await assert.rejects(f.bg.onMessage({ type: MSG.OPEN, url: 'https://b.test/' }, { tab: f.tabMap.get(10) }), /no window/);
  assert.deepEqual(f.dimsFor(10), [20]);
});

test('ACT-4, ACT-3: popup closed before it is on record leaves no dimming and can still be reopened', async () => {
  const f = createFakeHost();
  const origCreate = f.host.windows.create;
  f.host.windows.create = async (opts) => {
    const popup = await origCreate(opts);
    // Simulate immediate close before openPopup calls tabs.get()
    f.tabMap.delete(popup.tabs[0].id);
    f.winMap.delete(popup.id);
    return popup;
  };

  await assert.rejects(f.bg.onMessage({ type: MSG.OPEN, url: 'https://closed-early.test/' }, { tab: f.tabMap.get(10) }));
  assert.equal(f.openPopups().length, 0);
  assert.equal(f.dimsFor(10).at(-1), 0);

  // Reopen brings back the popup that closed early.
  f.host.windows.create = origCreate;
  await f.bg.onMessage({ type: MSG.HOTKEY_REOPEN }, { tab: f.tabMap.get(10) });
  assert.equal(f.openPopups().length, 1);
  assert.equal(f.openPopups()[0].tab.url, 'https://closed-early.test/');
});

test('ACT-4: moving a tab into its own page popup does not dim that tab', async () => {
  const f = createFakeHost();
  await f.bg.onMessage({ type: MSG.HOTKEY_TOGGLE }, { tab: f.tabMap.get(10) });
  assert.equal(f.openPopups().length, 1);
  assert.equal(f.openPopups()[0].tab.id, 10);
  assert.deepEqual(f.dimsFor(10), []);
});

test('ENG-1, OPEN-1, ACT-2: context menu items follow engine count, escaping, focus, pin, and rapid updates', async () => {
  const f = createFakeHost();
  await f.bg.onInstalled();

  await f.host.storage.sync.set({ engines: [{ name: 'Only', url: 'https://s.test/?q=%s' }] });
  assert.deepEqual(f.itemsFor('selection'), ['Search with Only']);

  await f.host.storage.sync.set({
    engines: [
      { name: 'Q&A && %s 100% %s', url: 'https://a.test/?q=%s' },
      { name: 'Find %s', url: 'https://b.test/?q=%s' },
    ],
  });
  assert.deepEqual(f.itemsFor('selection'), ['Search in popup', 'search > Q&&A &&&& %\u{2060}s 100% %\u{2060}s', 'search > Find %\u{2060}s']);

  // Rapid concurrent changes leave the last one winning.
  await Promise.all([
    f.host.storage.sync.set({ engines: [{ name: 'A', url: 'https://a.test/?q=%s' }] }),
    f.host.storage.sync.set({ engines: [{ name: 'D', url: 'https://d.test/?q=%s' }, { name: 'E', url: 'https://e.test/?q=%s' }] }),
  ]);
  assert.deepEqual(f.itemsFor('selection'), ['Search in popup', 'search > D', 'search > E']);

  // Open popup, focus it, pin it while menu is off, then turn menu back on.
  await f.bg.onMessage({ type: MSG.OPEN, url: 'https://one.test/' }, { tab: f.tabMap.get(10) });
  const [popup] = f.openPopups();
  await f.bg.onWindowFocusChanged(popup.id);
  assert.equal(f.menuItems.get('pin')?.title, 'Pin popup');
  assert.equal(f.menuItems.has('openPage'), false);

  await f.host.storage.sync.set({ contextMenu: false });
  assert.equal(f.menuItems.size, 0);

  await f.bg.onMessage({ type: MSG.HOTKEY_PIN }, { tab: popup.tab });
  assert.equal(f.menuItems.size, 0);

  await f.host.storage.sync.set({ contextMenu: true });
  assert.equal(f.menuItems.get('pin')?.title, 'Unpin popup');
});

test('OPEN-5: stripTracking removes tracking params on open while preserving raw encoding and leaving searches intact', async () => {
  const f = createFakeHost();
  await f.host.storage.sync.set({ stripTracking: true });

  const cases = [
    ['https://a.test/?utm_source=x&id=1&UTM_Medium=y&fbclid=z', 'https://a.test/?id=1'],
    ['https://a.test/page?gclid=1#part?utm_source=x', 'https://a.test/page#part?utm_source=x'],
    ['https://a.test/?q=a%20b+c&empty&x=%7e&utm_id=1&q=2', 'https://a.test/?q=a%20b+c&empty&x=%7e&q=2'],
    ['https://a.test/?utm=1&my_utm_source=2&ref=utm_source', 'https://a.test/?utm=1&my_utm_source=2&ref=utm_source'],
  ];
  for (const [input, expected] of cases) {
    await f.bg.onMessage({ type: MSG.OPEN, url: input }, { tab: f.tabMap.get(10) });
    assert.equal(f.openPopups().at(-1).tab.url, expected, input);
  }
});

test('OPEN-4, CLOSE-1: tab opened by script becomes link popup even if normal window focuses first or opener closes', async () => {
  const f = createFakeHost();
  await f.bg.onMessage({ type: MSG.OPEN, url: 'https://one.test/' }, { tab: f.tabMap.get(10) });
  const [popup] = f.openPopups();
  await f.bg.onWindowFocusChanged(popup.id);

  // Simulate opener closing before tabs.query resolves for the newly created tab.
  const childTab = { id: 500, windowId: 1, index: 1, active: true, status: 'loading', incognito: false, url: 'https://two.test/' };
  f.tabMap.set(childTab.id, childTab);

  const origQuery = f.host.tabs.query;
  let releaseQuery;
  f.host.tabs.query = async (filter) => {
    await new Promise((r) => { releaseQuery = r; });
    f.host.tabs.query = origQuery;
    return origQuery(filter);
  };

  const created = f.bg.onTabCreated(childTab);
  // Opener closes before lookup finishes, and normal window gets focus.
  await f.host.windows.remove(popup.id);
  const focused = f.bg.onWindowFocusChanged(1);
  releaseQuery();
  await Promise.all([created, focused]);

  assert.equal(f.openPopups().length, 1);
  assert.equal(f.openPopups()[0].tab.id, 500);
  assert.equal(f.openPopups()[0].tab.url, 'https://two.test/');
});

test('OPEN-4, CLOSE-1: user tab created while auto-close is closing a popup stays a normal tab', async () => {
  const f = createFakeHost();
  await f.bg.onMessage({ type: MSG.OPEN, url: 'https://one.test/' }, { tab: f.tabMap.get(10) });
  const [popup] = f.openPopups();
  await f.bg.onWindowFocusChanged(popup.id);

  const origRemove = f.host.windows.remove;
  f.host.windows.remove = async (id) => {
    const userTab = { id: 600, windowId: 1, index: 1, active: true, status: 'loading', incognito: false, url: 'https://user.test/' };
    f.tabMap.set(userTab.id, userTab);
    await f.bg.onTabCreated(userTab);
    return origRemove(id);
  };

  f.advance(2000);
  await f.bg.onWindowFocusChanged(1);

  assert.equal(f.openPopups().length, 0);
  assert.equal(f.tabMap.get(600).windowId, 1);
});

test('OPEN-4, CLOSE-1: background tab from popup refocuses opener and only first focus within 1s is ignored', async () => {
  const f = createFakeHost();
  await f.bg.onMessage({ type: MSG.OPEN, url: 'https://one.test/' }, { tab: f.tabMap.get(10) });
  const [popup] = f.openPopups();
  await f.bg.onWindowFocusChanged(popup.id);

  const bgTab = { id: 700, windowId: 1, index: 1, active: false, openerTabId: popup.tab.id, status: 'loading', incognito: false, url: 'https://bg.test/' };
  f.tabMap.set(bgTab.id, bgTab);
  await f.bg.onTabCreated(bgTab);

  // First focus within 1s: ignored, popup stays open and gets focus back.
  f.advance(200);
  await f.bg.onWindowFocusChanged(1);
  assert.equal(f.openPopups().length, 1);
  assert.equal(f.lastFocusedId, popup.id);

  // Second focus (even within 1s): auto-closes the popup.
  f.advance(200);
  await f.bg.onWindowFocusChanged(1);
  assert.equal(f.openPopups().length, 0);
});

test('ACT-3, POS-1: reopen waits for closing popup lock, clamps bounds to connected display, and survives worker restart', async () => {
  const f = createFakeHost();
  await f.bg.onMessage({ type: MSG.OPEN, url: 'https://one.test/' }, { tab: f.tabMap.get(10) });
  const [popup] = f.openPopups();

  // Move popup to (1100, 300, 700x600) and settle bounds.
  const movedBounds = { id: popup.id, type: 'popup', state: 'normal', left: 1100, top: 300, width: 700, height: 600 };
  f.winMap.set(popup.id, { ...f.winMap.get(popup.id), ...movedBounds });
  await f.bg.onWindowBoundsChanged(movedBounds);

  // Simulate worker restart before concurrent close + reopen on a smaller display.
  const restarted = f.restartWorker();
  f.setDisplays([{ isPrimary: true, bounds: { left: 0, top: 0, width: 1000, height: 500 }, workArea: { left: 0, top: 0, width: 1000, height: 500 } }]);
  const closing = f.host.windows.remove(popup.id);
  const reopening = restarted.onMessage({ type: MSG.HOTKEY_REOPEN }, { tab: f.tabMap.get(10) });
  await Promise.all([closing, reopening]);

  const [reopened] = f.openPopups();
  assert.equal(reopened.tab.url, 'https://one.test/');
  assert.deepEqual({ left: reopened.left, top: reopened.top, width: reopened.width, height: reopened.height }, { left: 300, top: 0, width: 700, height: 500 });
});

test('OPEN-4, POS-2: script-opened tab with late URL still gets saved per-site size', async () => {
  const f = createFakeHost();
  await f.host.storage.local.set({ siteSizes: { 'late.test': { width: 700, height: 500 } } });
  await f.bg.onMessage({ type: MSG.OPEN, url: 'https://one.test/' }, { tab: f.tabMap.get(10) });
  const [popup] = f.openPopups();

  const childTab = { id: 800, windowId: 1, index: 1, active: true, openerTabId: popup.tab.id, status: 'loading', incognito: false, url: '' };
  f.tabMap.set(childTab.id, childTab);

  let gets = 0;
  const origGet = f.host.tabs.get;
  f.host.tabs.get = async (id) => {
    const tab = await origGet(id);
    if (id === 800 && ++gets >= 3) tab.url = 'https://late.test/two';
    return tab;
  };

  await f.bg.onTabCreated(childTab);
  const child = f.openPopups().find((p) => p.tab.id === 800);
  assert.equal(child.width, 700);
  assert.equal(child.height, 500);
});

test('OPEN-2, SET-1: toolbar icon and incognito menu report clear problem messages', async () => {
  const f = createFakeHost();
  await f.host.storage.sync.set({ toolbarIcon: 'search', engines: [] });
  await f.bg.onActionClicked(f.tabMap.get(10));
  assert.deepEqual(f.badge.get(10), { text: '!', title: 'No engine to search with. Add one on the options page.' });

  await f.bg.onContextMenuClicked({ menuItemId: 'openIncognito', linkUrl: 'https://secret.test/' }, f.tabMap.get(10));
  assert.equal(f.badge.get(10).text, '!');
  assert.match(f.badge.get(10).title, /allow Poplet in incognito/);
  assert.equal(f.openPopups().length, 0);
});

test('ACT-3, POS-2: superseded bounds changes do not clear moved mid-drag before final settle', async () => {
  const timers = new Map();
  let nextTimer = 1;
  const f = createFakeHost({
    clock: {
      now: () => 10_000,
      setTimeout(fn) {
        const id = nextTimer++;
        timers.set(id, fn);
        return id;
      },
      clearTimeout(id) {
        timers.delete(id);
      },
    },
  });

  await f.bg.onMessage({ type: MSG.OPEN, url: 'https://one.test/' }, { tab: f.tabMap.get(10) });
  const [popup] = f.openPopups();

  // First drag tick: records moved and schedules one settle timer.
  const firstBounds = { id: popup.id, type: 'popup', state: 'normal', left: 100, top: 100, width: 1200, height: 900 };
  f.winMap.set(popup.id, { ...f.winMap.get(popup.id), ...firstBounds });
  const tick1 = f.bg.onWindowBoundsChanged(firstBounds);

  // Second drag tick supersedes tick 1: only one timer remains.
  const secondBounds = { id: popup.id, type: 'popup', state: 'normal', left: 300, top: 150, width: 1200, height: 900 };
  f.winMap.set(popup.id, { ...f.winMap.get(popup.id), ...secondBounds });
  const tick2 = f.bg.onWindowBoundsChanged(secondBounds);

  await tick1;
  assert.equal(timers.size, 1);

  // Once the final timer fires, closing and reopening restores the settled position.
  const [settle] = timers.values();
  settle();
  await tick2;
  await f.host.windows.remove(popup.id);
  await f.bg.onMessage({ type: MSG.HOTKEY_REOPEN }, { tab: f.tabMap.get(10) });
  const [reopened] = f.openPopups();
  assert.deepEqual({ left: reopened.left, top: reopened.top, width: reopened.width, height: reopened.height }, { left: 300, top: 150, width: 1200, height: 900 });
});

test('POS-1: navigation in another tab does not wipe cached lastMenu pointer for the active menu tab', async () => {
  const f = createFakeHost();
  await f.host.storage.sync.set({ position: 'pointer', defaultWidth: 400, defaultHeight: 300 });
  // Simulate a busy page that never answers MENU_POINTER_QUERY so menuPointer falls back to lastMenu.
  const origSend = f.host.tabs.sendMessage;
  f.host.tabs.sendMessage = (tabId, message, options) => (
    message.type === MSG.MENU_POINTER_QUERY ? new Promise(() => {}) : origSend(tabId, message, options)
  );

  await f.bg.onMessage({ type: MSG.MENU_OPENED, pointer: { x: 80, y: 90 } }, { tab: f.tabMap.get(10), frameId: 0 });

  // Another tab starts loading: cached pointer for tab 10 stays intact and opens near (80, 90).
  await f.bg.onTabUpdated(999, { status: 'loading' }, { id: 999, windowId: 1, url: 'https://other.test/' });
  await f.bg.onContextMenuClicked({ menuItemId: 'openTarget', linkUrl: 'https://near.test/', frameId: 0 }, f.tabMap.get(10));
  const [near] = f.openPopups();
  assert.equal(near.left, 90);
  assert.equal(near.top, 90);

  // Tab 10 itself navigates: cached pointer is cleared, so next menu falls back to centre when page is silent.
  f.host.tabs.sendMessage = origSend;
  await f.bg.onTabUpdated(10, { url: 'https://source.test/next' }, { id: 10, windowId: 1, url: 'https://source.test/next' });
  await f.bg.onContextMenuClicked({ menuItemId: 'openTarget', linkUrl: 'https://centred.test/', frameId: 0 }, f.tabMap.get(10));
  const centred = f.openPopups().at(-1);
  assert.equal(centred.left, 760);
  assert.equal(centred.top, 390);
});

test('concurrent popup opens and closes preserve every update even when one fails', async () => {
  const f = createFakeHost();
  const origCreate = f.host.windows.create;
  let calls = 0;
  f.host.windows.create = async (opts) => {
    if (++calls === 2) throw new Error('boom');
    return origCreate(opts);
  };

  const results = await Promise.allSettled([
    f.bg.onMessage({ type: MSG.OPEN, url: 'https://one.test/' }, { tab: f.tabMap.get(10) }),
    f.bg.onMessage({ type: MSG.OPEN, url: 'https://two.test/' }, { tab: f.tabMap.get(10) }),
    f.bg.onMessage({ type: MSG.OPEN, url: 'https://three.test/' }, { tab: f.tabMap.get(10) }),
  ]);

  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 2);
  assert.equal(results.filter((r) => r.status === 'rejected').length, 1);
  const urls = f.openPopups().map((p) => p.tab.url).sort();
  assert.deepEqual(urls, ['https://one.test/', 'https://three.test/']);

  // Closing both concurrently records both for reopen.
  await Promise.all(f.openPopups().map((p) => f.host.windows.remove(p.id)));
  assert.equal(f.openPopups().length, 0);
  await f.bg.onMessage({ type: MSG.HOTKEY_REOPEN }, { tab: f.tabMap.get(10) });
  await f.bg.onMessage({ type: MSG.HOTKEY_REOPEN }, { tab: f.tabMap.get(10) });
  assert.deepEqual(f.openPopups().map((p) => p.tab.url).sort(), ['https://one.test/', 'https://three.test/']);
});
