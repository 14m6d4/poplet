const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createOptionsStore } = require('../../extension/lib/options-store.js');

function createFakeStorage() {
  const syncData = {};
  const localData = {};
  let syncError;
  return {
    syncData,
    localData,
    failNextSync(err) { syncError = err; },
    storage: {
      sync: {
        async get() { return structuredClone(syncData); },
        async set(values) {
          if (syncError) {
            const err = syncError;
            syncError = undefined;
            throw err;
          }
          Object.assign(syncData, structuredClone(values));
        },
      },
      local: {
        async get(key) { return key in localData ? { [key]: structuredClone(localData[key]) } : {}; },
        async set(values) { Object.assign(localData, structuredClone(values)); },
      },
    },
    locks: { request: (_name, fn) => fn() },
  };
}

test('SET-1, SET-3: debounced numeric saves coalesce and flush on demand or error', async () => {
  const f = createFakeStorage();
  let scheduled;
  const results = [];
  const store = createOptionsStore({
    storage: f.storage,
    locks: f.locks,
    clock: { setTimeout: (fn) => { scheduled = fn; return 1; }, clearTimeout: () => { scheduled = undefined; } },
    onSaveResult: (r) => results.push(r),
  });

  store.setSetting('defaultWidth', 800, { debounceMs: 500 });
  store.setSetting('defaultWidth', 900, { debounceMs: 500 });
  assert.equal(store.isUnsaved('defaultWidth'), true);
  assert.equal(f.syncData.defaultWidth, undefined);

  await store.flush();
  assert.equal(store.isUnsaved('defaultWidth'), false);
  assert.equal(f.syncData.defaultWidth, 900);
  assert.equal(results.at(-1).saved, true);

  f.failNextSync(new Error('quota exceeded'));
  const res = await store.setSetting('autoClose', false);
  assert.equal(res.failed, true);
  assert.equal(res.message, 'The change is not saved: quota exceeded');
});

test('KEY-1: checkHotkey detects duplicates and formats status messages', () => {
  const f = createFakeStorage();
  const store = createOptionsStore({ storage: f.storage, locks: f.locks });
  const current = { hotkeyToggle: 'Alt+P', hotkeyPin: 'Alt+K' };
  const labels = { hotkeyToggle: '“Toggle”', hotkeyPin: '“Pin”' };

  assert.deepEqual(store.checkHotkey('hotkeyToggle', 'Alt+K', current, labels), {
    ok: false,
    message: 'Alt+K is already the hotkey for “Pin”.',
  });
  assert.deepEqual(store.checkHotkey('hotkeyToggle', 'Ctrl+P', current, labels), {
    ok: true,
    hotkey: 'Ctrl+P',
    message: 'The hotkey for “Toggle” is now Ctrl+P.',
  });
  assert.deepEqual(store.checkHotkey('hotkeyToggle', '', current, labels), {
    ok: true,
    hotkey: '',
    message: '“Toggle” has no hotkey now.',
  });
  assert.equal(store.defaultHotkey('hotkeyToggle'), 'Alt+P');
});

test('ENG-1: saveEngines keeps last valid row on invalid edit and warns when empty', async () => {
  const f = createFakeStorage();
  const store = createOptionsStore({ storage: f.storage, locks: f.locks });
  const prev = { name: 'Good', url: 'https://good.test/?q=%s' };

  const bad = await store.saveEngines([
    { name: 'Good', url: 'not-a-url', saved: prev },
    { name: 'New', url: 'https://new.test/?q=%s', saved: undefined },
  ]);
  assert.equal(bad.ok, true);
  assert.match(bad.message, /^Engine 1 is not saved:/);
  assert.deepEqual(f.syncData.engines, [prev, { name: 'New', url: 'https://new.test/?q=%s' }]);

  const empty = await store.saveEngines([]);
  assert.equal(empty.message, 'With no engine, selected text cannot be searched.');
  assert.deepEqual(f.syncData.engines, []);
});

test('SITE-1, POS-2: addBlockedSite normalizes, deduplicates, and clearSiteSizes clears local store', async () => {
  const f = createFakeStorage();
  f.localData.siteSizes = { 'example.com': { width: 500, height: 500 } };
  const store = createOptionsStore({ storage: f.storage, locks: f.locks });

  const invalid = await store.addBlockedSite('not a host!', []);
  assert.equal(invalid.ok, false);
  assert.match(invalid.message, /is not a hostname/);

  const added = await store.addBlockedSite('https://Example.COM/path', []);
  assert.equal(added.ok, true);
  assert.equal(added.site, 'example.com');
  assert.equal(added.message, 'example.com is blocked.');
  assert.deepEqual(f.syncData.blockedSites, ['example.com']);

  const dup = await store.addBlockedSite('example.com', ['example.com']);
  assert.equal(dup.ok, false);
  assert.equal(dup.message, 'example.com is already in the list.');

  assert.equal(await store.clearSiteSizes(), 'Remembered sizes cleared.');
  assert.deepEqual(f.localData.siteSizes, {});
});

test('SET-4: exportJson and importJson validate files, report partial imports, and reject duplicate hotkeys', async () => {
  const f = createFakeStorage();
  const store = createOptionsStore({ storage: f.storage, locks: f.locks });

  assert.equal(await store.importJson('not json'), 'Nothing is imported: this is not a file with settings of Poplet.');
  assert.equal(await store.importJson(JSON.stringify({ hotkeyToggle: 'Alt+K' })), 'Nothing is imported: two actions would have the hotkey Alt+K.');

  const partial = await store.importJson(JSON.stringify({ defaultWidth: 10, autoClose: false }));
  assert.equal(partial, 'Settings imported, except those without a valid value: defaultWidth.');
  assert.equal(f.syncData.autoClose, false);
  assert.equal(f.syncData.defaultWidth, undefined);

  const exported = JSON.parse(await store.exportJson());
  assert.equal(exported.autoClose, false);
  assert.equal(exported.defaultWidth, 1200);
});

test('SET-1, SET-4: isUnsaved stays true in flight, flushes serialize, and export waits for active writes', async () => {
  const f = createFakeStorage();
  const pendingWrites = [];
  const origSet = f.storage.sync.set;
  f.storage.sync.set = (values) => new Promise((resolve, reject) => {
    pendingWrites.push({ values, resolve: () => origSet(values).then(resolve, reject), reject });
  });

  const results = [];
  const store = createOptionsStore({ storage: f.storage, locks: f.locks, onSaveResult: (r) => results.push(r) });

  const first = store.setSetting('defaultWidth', 800);
  // While first write is in flight, isUnsaved stays true and second write queues behind it.
  assert.equal(store.isUnsaved('defaultWidth'), true);
  await Promise.resolve();
  assert.equal(pendingWrites.length, 1);

  const second = store.setSetting('defaultWidth', 950);
  await Promise.resolve();
  assert.equal(pendingWrites.length, 1);

  // First write fails while second is queued: isUnsaved must stay true during first's onSaveResult.
  pendingWrites[0].reject(new Error('transient'));
  await first;
  await Promise.resolve();
  assert.equal(results[0].failed, true);
  assert.equal(store.isUnsaved('defaultWidth'), true);
  assert.equal(pendingWrites.length, 2);

  // exportJson() waits for the second in-flight write before reading storage.
  const exporting = store.exportJson();
  await pendingWrites[1].resolve();
  await second;
  assert.equal(store.isUnsaved('defaultWidth'), false);
  assert.equal(JSON.parse(await exporting).defaultWidth, 950);
});
