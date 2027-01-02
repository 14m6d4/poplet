const { test } = require('node:test');
const assert = require('node:assert/strict');
const { INVALID_HOTKEY_MESSAGE, createOptions } = require('../../extension/lib/options.js');

function createHarness(initialSync = {}) {
  const syncData = structuredClone(initialSync);
  const localData = {};
  let syncError;
  const fields = {};
  let engines = [];
  let sites = [];
  const messages = {};
  const events = [];

  const storage = {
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
  };

  const view = {
    setField(name, value) { fields[name] = value; },
    setEngines(rows) { engines = structuredClone(rows); events.push(['setEngines', rows.length]); },
    addEngineRow() { engines.push({ name: '', url: '' }); events.push(['addEngineRow']); },
    moveEngineRow(index, delta) {
      const [moved] = engines.splice(index, 1);
      engines.splice(index + delta, 0, moved);
      events.push(['moveEngineRow', index, delta]);
    },
    removeEngineRow(index) { engines.splice(index, 1); events.push(['removeEngineRow', index]); },
    setSites(next) { sites = [...next]; events.push(['setSites', next.length]); },
    addSiteRow(site) { sites.push(site); events.push(['addSiteRow', site]); },
    removeSiteRow(site) { sites = sites.filter((s) => s !== site); events.push(['removeSiteRow', site]); },
    setMessage(kind, text) { messages[kind] = text; },
  };

  let scheduled;
  const clock = {
    setTimeout(fn) { scheduled = fn; return 1; },
    clearTimeout() { scheduled = undefined; },
  };

  const options = createOptions({
    storage,
    locks: { request: (_name, fn) => fn() },
    clock,
    hotkeyLabels: {
      hotkeyToggle: '“Toggle”',
      hotkeySearch: '“Search”',
      hotkeyPin: '“Pin”',
      hotkeyReopen: '“Reopen”',
    },
    view,
  });

  return {
    options,
    storage,
    syncData,
    localData,
    fields,
    messages,
    events,
    get engines() { return engines; },
    get sites() { return sites; },
    failNextSync(err) { syncError = err; },
    runTimer() { const fn = scheduled; scheduled = undefined; return fn?.(); },
  };
}

test('SET-1, SET-3: debounced numeric saves coalesce, flush on demand, and roll back view on error', async () => {
  const h = createHarness({ autoClose: true, defaultWidth: 1200 });
  await h.options.sync();
  assert.equal(h.fields.defaultWidth, 1200);

  h.options.setSetting('defaultWidth', 800, { debounceMs: 500 });
  h.options.setSetting('defaultWidth', 900, { debounceMs: 500 });
  assert.equal(h.options.isUnsaved('defaultWidth'), true);
  assert.equal(h.syncData.defaultWidth, 1200);

  const flushed = await h.options.flush();
  assert.equal(flushed.saved, true);
  assert.equal(h.options.isUnsaved('defaultWidth'), false);
  assert.equal(h.syncData.defaultWidth, 900);
  assert.equal(h.messages.save, '');

  h.failNextSync(new Error('quota exceeded'));
  const res = await h.options.setSetting('autoClose', false);
  assert.equal(res.failed, true);
  assert.equal(h.messages.save, 'The change is not saved: quota exceeded');
  assert.equal(h.fields.autoClose, true);
});

test('SET-1: editing guard protects an active field from external sync updates until focusout', async () => {
  const h = createHarness({ defaultWidth: 1200, dim: true });
  await h.options.sync();

  h.options.startEditing('defaultWidth');
  h.syncData.defaultWidth = 1000;
  h.syncData.dim = false;
  await h.options.sync(['defaultWidth', 'dim']);
  assert.equal(h.fields.defaultWidth, 1200);
  assert.equal(h.fields.dim, false);

  await h.options.stopEditing('defaultWidth', true);
  assert.equal(h.fields.defaultWidth, 1000);
});

test('KEY-1: hotkeys validate conflicts, persist atomically, reject invalid keys, and roll back on write failure', async () => {
  const h = createHarness();
  await h.options.sync();

  // Conflict against another action's hotkey.
  const conflict = await h.options.setHotkey('hotkeyToggle', 'Alt+K');
  assert.equal(conflict.ok, false);
  assert.equal(h.messages.hotkey, 'Alt+K is already the hotkey for “Pin”.');
  assert.equal(h.fields.hotkeyToggle, 'Alt+P');

  // Record valid key via handleHotkeyKey.
  const handled = h.options.handleHotkeyKey('hotkeyToggle', {
    key: 'p', code: 'KeyP', ctrlKey: true, altKey: false, metaKey: false, shiftKey: false,
    repeat: false, getModifierState: () => false,
  });
  assert.equal(handled, true);
  await h.options.flush();
  assert.equal(h.fields.hotkeyToggle, 'Ctrl+P');
  assert.equal(h.syncData.hotkeyToggle, 'Ctrl+P');
  assert.equal(h.messages.hotkey, 'The hotkey for “Toggle” is now Ctrl+P.');

  // Reject single-character key without modifier.
  assert.equal(h.options.handleHotkeyKey('hotkeyToggle', {
    key: 'p', code: 'KeyP', ctrlKey: false, altKey: false, metaKey: false, shiftKey: false,
    repeat: false, getModifierState: () => false,
  }), false);
  assert.equal(h.messages.hotkey, INVALID_HOTKEY_MESSAGE);

  // Clear and reset.
  await h.options.clearHotkey('hotkeyToggle');
  assert.equal(h.fields.hotkeyToggle, '');
  assert.equal(h.messages.hotkey, '“Toggle” has no hotkey now.');

  await h.options.resetHotkey('hotkeyToggle');
  assert.equal(h.fields.hotkeyToggle, 'Alt+P');
  assert.equal(h.syncData.hotkeyToggle, 'Alt+P');

  // Write failure rolls back hotkey field and clears stale hotkey message.
  h.failNextSync(new Error('rate limit'));
  const failed = await h.options.clearHotkey('hotkeyPin');
  assert.equal(failed.ok, false);
  assert.equal(h.fields.hotkeyPin, 'Alt+K');
  assert.equal(h.messages.hotkey, '');
  assert.equal(h.messages.save, 'The change is not saved: rate limit');
});

test('ENG-1: engine edits keep last valid saved fallback on validation or quota failure, and roll back move/remove on failure', async () => {
  const prev = { name: 'Good', url: 'https://good.test/?q=%s' };
  const h = createHarness({ engines: [prev] });
  await h.options.sync();

  // Add draft row and edit both rows; invalid row 0 keeps its last saved valid value.
  h.options.addEngine();
  await h.options.editEngine(0, { name: 'Good', url: 'not-a-url' });
  const res = await h.options.editEngine(1, { name: 'New', url: 'https://new.test/?q=%s' });
  assert.equal(res.ok, true);
  assert.match(h.messages.engine, /^Engine 1 is not saved:/);
  assert.deepEqual(h.syncData.engines, [prev, { name: 'New', url: 'https://new.test/?q=%s' }]);

  // Quota error on edit must NOT overwrite saved fallback with the unsaved edit.
  h.failNextSync(new Error('QUOTA_BYTES_PER_ITEM quota exceeded'));
  const tooLong = `https://huge.test/?q=${'x'.repeat(9000)}&s=%s`;
  const failedEdit = await h.options.editEngine(0, { name: 'Good', url: tooLong });
  assert.equal(failedEdit.ok, false);
  assert.match(h.messages.engine, /^The engines are not saved:/);
  // Breaking row 0 after a failed edit still falls back to `prev`, never `tooLong`.
  await h.options.editEngine(0, { name: 'Good', url: 'still-invalid' });
  assert.deepEqual(h.syncData.engines, [prev, { name: 'New', url: 'https://new.test/?q=%s' }]);

  // Failed remove rolls back the rendered engine list to stored state.
  h.failNextSync(new Error('write failed'));
  const failedRemove = await h.options.removeEngine(1);
  assert.equal(failedRemove.ok, false);
  assert.equal(h.engines.length, 2);

  // Successful removal of all rows warns that search is unavailable.
  await h.options.removeEngine(1);
  await h.options.removeEngine(0);
  assert.equal(h.messages.engine, 'With no engine, selected text cannot be searched.');
  assert.deepEqual(h.syncData.engines, []);
});

test('SITE-1, POS-2: blocked sites never mutate view on write failure, and clearSiteSizes resets local store', async () => {
  const h = createHarness();
  h.localData.siteSizes = { 'example.com': { width: 500, height: 500 } };
  await h.options.sync();

  const invalid = await h.options.addBlockedSite('not a host!');
  assert.equal(invalid.ok, false);
  assert.match(h.messages.site, /is not a hostname/);
  assert.deepEqual(h.sites, []);

  // Failed add must NOT append to view or clear input.
  h.failNextSync(new Error('quota'));
  const failedAdd = await h.options.addBlockedSite('https://Example.COM/path');
  assert.equal(failedAdd.ok, false);
  assert.equal(h.messages.site, 'The blocked sites are not saved: quota');
  assert.deepEqual(h.sites, []);
  assert.equal(h.events.filter(([e]) => e === 'addSiteRow').length, 0);

  // Successful add updates view and storage; duplicate is rejected.
  const added = await h.options.addBlockedSite('https://Example.COM/path');
  assert.equal(added.ok, true);
  assert.deepEqual(h.sites, ['example.com']);
  assert.deepEqual(h.syncData.blockedSites, ['example.com']);
  assert.equal(h.messages.site, 'example.com is blocked.');

  const dup = await h.options.addBlockedSite('example.com');
  assert.equal(dup.ok, false);
  assert.equal(h.messages.site, 'example.com is already in the list.');

  // Failed remove must keep the site in view and state.
  h.failNextSync(new Error('quota'));
  const failedRemove = await h.options.removeBlockedSite('example.com');
  assert.equal(failedRemove.ok, false);
  assert.equal(h.messages.site, 'The blocked sites are not saved: quota');
  assert.deepEqual(h.sites, ['example.com']);

  // Successful remove updates view and storage.
  const removed = await h.options.removeBlockedSite('example.com');
  assert.equal(removed.ok, true);
  assert.deepEqual(h.sites, []);
  assert.deepEqual(h.syncData.blockedSites, []);

  assert.equal(await h.options.clearSiteSizes(), 'Remembered sizes cleared.');
  assert.equal(h.messages.sizesCleared, 'Remembered sizes cleared.');
  assert.deepEqual(h.localData.siteSizes, {});
});

test('SET-4: exportJson and importJson validate files, report partial imports, and reject duplicate hotkeys', async () => {
  const h = createHarness();
  await h.options.sync();

  assert.equal(await h.options.importJson('not json'), 'Nothing is imported: this is not a file with settings of Poplet.');
  assert.equal(h.messages.file, 'Nothing is imported: this is not a file with settings of Poplet.');
  assert.equal(
    await h.options.importJson(JSON.stringify({ hotkeyToggle: 'Alt+K' })),
    'Nothing is imported: two actions would have the hotkey Alt+K.',
  );

  const partial = await h.options.importJson(JSON.stringify({ defaultWidth: 10, autoClose: false }));
  assert.equal(partial, 'Settings imported, except those without a valid value: defaultWidth.');
  assert.equal(h.syncData.autoClose, false);
  assert.equal(h.syncData.defaultWidth, undefined);

  const exported = JSON.parse(await h.options.exportJson());
  assert.equal(exported.autoClose, false);
  assert.equal(exported.defaultWidth, 1200);
});

test('SET-1, SET-4: isUnsaved stays true in flight, flushes serialize, and export waits for active writes', async () => {
  const h = createHarness();
  await h.options.sync();
  const pendingWrites = [];
  const origSet = h.storage.sync.set;
  h.storage.sync.set = (values) => new Promise((resolve, reject) => {
    pendingWrites.push({ values, resolve: () => origSet(values).then(resolve, reject), reject });
  });

  const first = h.options.setSetting('defaultWidth', 800);
  assert.equal(h.options.isUnsaved('defaultWidth'), true);
  await Promise.resolve();
  assert.equal(pendingWrites.length, 1);

  const second = h.options.setSetting('defaultWidth', 950);
  await Promise.resolve();
  assert.equal(pendingWrites.length, 1);

  // First write fails while second is queued: isUnsaved stays true, so rollback does not clobber 950.
  pendingWrites[0].reject(new Error('transient'));
  const firstResult = await first;
  await Promise.resolve();
  assert.equal(firstResult.failed, true);
  assert.equal(h.options.isUnsaved('defaultWidth'), true);
  assert.equal(pendingWrites.length, 2);

  // exportJson() waits for the second in-flight write before reading storage.
  const exporting = h.options.exportJson();
  await pendingWrites[1].resolve();
  await second;
  assert.equal(h.options.isUnsaved('defaultWidth'), false);
  assert.equal(JSON.parse(await exporting).defaultWidth, 950);
});
