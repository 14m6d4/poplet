(() => {
  const { engineError } = typeof require === 'function' ? require('./url.js') : globalThis.Poplet.url;
  const { siteOf } = typeof require === 'function' ? require('./site.js') : globalThis.Poplet.site;
  const { SETTINGS, parseSettings, readSettings } = typeof require === 'function' ? require('./settings.js') : globalThis.Poplet.settings;
  const { hotkeyOf, sharedHotkey } = typeof require === 'function' ? require('./hotkey.js') : globalThis.Poplet.hotkey;

  const INVALID_HOTKEY_MESSAGE = 'A hotkey needs Ctrl, Alt or Meta, or is a function key. Ctrl and Alt together are not possible: Windows sends them for AltGr.';
  const HOTKEY_KEYS = Object.keys(SETTINGS).filter((name) => name.startsWith('hotkey'));

  const noop = () => {};

  function createOptions({
    storage,
    locks = globalThis.navigator?.locks,
    clock = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id) },
    hotkeyLabels = {},
    view: rawView = {},
  }) {
    const view = {
      setField: noop,
      setEngines: noop,
      addEngineRow: noop,
      moveEngineRow: noop,
      removeEngineRow: noop,
      setSites: noop,
      addSiteRow: noop,
      removeSiteRow: noop,
      setMessage: noop,
      ...rawView,
    };

    // Loaded settings snapshot and per-section state owned behind this seam.
    let current = readSettings({});
    let editing;
    let engineRows = [];
    let enginesLoaded = false;
    let sites = [];
    let sitesLoaded = false;

    // Save state: pending edits waiting to flush, and counts of keys currently in flight in storage.sync.set.
    let pending = {};
    const inFlight = new Map();
    let saveTimer;
    let saveQueue = Promise.resolve();
    let engineQueue = Promise.resolve();
    let engineVersion = 0;

    const labelOf = (name) => hotkeyLabels[name] ?? name;
    const savedEngines = () => engineRows.map(({ saved }) => saved).filter(Boolean);
    const engineDrafts = () => engineRows.map(({ name, url }) => ({ name, url }));

    function releaseInFlight(keys) {
      for (const key of keys) {
        const next = (inFlight.get(key) ?? 1) - 1;
        if (next > 0) inFlight.set(key, next);
        else inFlight.delete(key);
      }
    }

    function isUnsaved(name) {
      return name in pending || inFlight.has(name);
    }

    async function readStored() {
      return readSettings(await storage.sync.get());
    }

    async function sync(names = Object.keys(SETTINGS)) {
      const settings = await readStored();
      for (const name of names) {
        if (!(name in SETTINGS) || isUnsaved(name) || name === editing) continue;
        current[name] = settings[name];
        if (name === 'engines') {
          // Not after a write of this page: that would take the focus, and a row that is not saved yet.
          if (!enginesLoaded || JSON.stringify(settings.engines) !== JSON.stringify(savedEngines())) {
            enginesLoaded = true;
            engineRows = settings.engines.map((engine) => ({ name: engine.name, url: engine.url, saved: engine }));
            view.setEngines(engineDrafts());
          }
        } else if (name === 'blockedSites') {
          // Not after a write of this page: that would take the focus.
          if (!sitesLoaded || JSON.stringify(settings.blockedSites) !== JSON.stringify(sites)) {
            sitesLoaded = true;
            sites = [...settings.blockedSites];
            view.setSites([...sites]);
          }
        } else {
          view.setField(name, settings[name]);
        }
      }
      return settings;
    }

    function startEditing(name) {
      editing = name;
    }

    function stopEditing(name, isValid) {
      if (name !== editing || !isValid) return;
      // Without a change event the text is the old one again, and the setting can have a new value by now.
      editing = undefined;
      return sync([name]);
    }

    function flush() {
      clock.clearTimeout(saveTimer);
      const values = pending;
      pending = {};
      const keys = Object.keys(values);
      if (!keys.length) return saveQueue.then(() => ({ saved: false, keys: [] }));
      for (const key of keys) inFlight.set(key, (inFlight.get(key) ?? 0) + 1);
      const run = saveQueue.then(async () => {
        try {
          await storage.sync.set(values);
          releaseInFlight(keys);
          view.setMessage('save', '');
          return { saved: true, keys, message: '' };
        } catch (error) {
          releaseInFlight(keys);
          const message = `The change is not saved: ${error.message}`;
          // It can say that the refused hotkey is set.
          view.setMessage('hotkey', '');
          view.setMessage('save', message);
          await sync(keys);
          return { saved: false, keys, failed: true, message };
        }
      });
      saveQueue = run.then(() => {}, () => {});
      return run;
    }

    function setSetting(name, value, { debounceMs = 0 } = {}) {
      editing = undefined;
      current[name] = value;
      pending[name] = value;
      clock.clearTimeout(saveTimer);
      if (debounceMs > 0) {
        saveTimer = clock.setTimeout(() => { flush(); }, debounceMs);
        return undefined;
      }
      return flush();
    }

    async function setHotkey(name, hotkey) {
      const taken = hotkey && HOTKEY_KEYS.find((other) => other !== name && current[other] === hotkey);
      if (taken) {
        const message = `${hotkey} is already the hotkey for ${labelOf(taken)}.`;
        view.setMessage('hotkey', message);
        return { ok: false, message };
      }
      const message = hotkey
        ? `The hotkey for ${labelOf(name)} is now ${hotkey}.`
        : `${labelOf(name)} has no hotkey now.`;
      view.setField(name, hotkey);
      view.setMessage('hotkey', message);
      const result = await setSetting(name, hotkey);
      return result.saved
        ? { ok: true, hotkey, message }
        : { ok: false, hotkey, message: result.message };
    }

    function handleHotkeyKey(name, event) {
      const hotkey = hotkeyOf(event);
      if (hotkey) {
        // Every one is a write, and the browser refuses more than 120 in a minute.
        if (!event.repeat) setHotkey(name, hotkey);
        return true;
      }
      if (event.key.length === 1) view.setMessage('hotkey', INVALID_HOTKEY_MESSAGE);
      return false;
    }

    function clearHotkey(name) {
      return setHotkey(name, '');
    }

    function resetHotkey(name) {
      return setHotkey(name, SETTINGS[name].fallback);
    }

    function queueEngineSave({ rollbackOnError = false, before, version = ++engineVersion } = {}) {
      const run = engineQueue.then(async () => {
        let message = '';
        const updated = engineRows.map((row, index) => {
          const engine = { name: row.name.trim(), url: row.url.trim() };
          const error = engineError(engine);
          if (error) {
            message ||= `Engine ${index + 1} is not saved: ${error}.`;
            return { ...row };
          }
          return { ...row, saved: engine };
        });
        if (!engineRows.length) message = 'With no engine, selected text cannot be searched.';
        const engines = updated.map(({ saved }) => saved).filter(Boolean);
        try {
          // The browser refuses a list of more than 8 KB.
          await storage.sync.set({ engines });
          if (version === engineVersion) engineRows = updated;
          current.engines = engines;
          view.setMessage('engine', message);
          return { ok: true, message, engines };
        } catch (error) {
          if (rollbackOnError && before && version === engineVersion) {
            engineRows = before;
            view.setEngines(engineDrafts());
          }
          const failMessage = `The engines are not saved: ${error.message}`;
          view.setMessage('engine', failMessage);
          return { ok: false, message: failMessage, engines: savedEngines() };
        }
      });
      engineQueue = run.then(() => {}, () => {});
      return run;
    }

    function addEngine() {
      engineRows.push({ name: '', url: '', saved: undefined });
      view.addEngineRow();
    }

    function editEngine(index, { name, url }) {
      if (!engineRows[index]) return Promise.resolve({ ok: false, message: '', engines: savedEngines() });
      engineRows[index] = { ...engineRows[index], name, url };
      return queueEngineSave();
    }

    function moveEngine(index, delta) {
      const target = index + delta;
      if (index < 0 || index >= engineRows.length || target < 0 || target >= engineRows.length) {
        return queueEngineSave();
      }
      const before = engineRows.map((row) => ({ ...row }));
      const [moved] = engineRows.splice(index, 1);
      engineRows.splice(target, 0, moved);
      view.moveEngineRow(index, delta);
      return queueEngineSave({ rollbackOnError: true, before });
    }

    function removeEngine(index) {
      if (index < 0 || index >= engineRows.length) return queueEngineSave();
      const before = engineRows.map((row) => ({ ...row }));
      engineRows.splice(index, 1);
      view.removeEngineRow(index);
      return queueEngineSave({ rollbackOnError: true, before });
    }

    async function addBlockedSite(raw) {
      const site = siteOf(raw);
      if (!site) {
        const message = `“${raw}” is not a hostname, such as example.com.`;
        view.setMessage('site', message);
        return { ok: false, message };
      }
      if (sites.includes(site)) {
        const message = `${site} is already in the list.`;
        view.setMessage('site', message);
        return { ok: false, message };
      }
      const next = [...sites, site];
      try {
        // The browser refuses a list of more than 8 KB.
        await storage.sync.set({ blockedSites: next });
        sites = next;
        current.blockedSites = next;
        view.addSiteRow(site);
        const message = `${site} is blocked.`;
        view.setMessage('site', message);
        return { ok: true, site, sites: [...sites], message };
      } catch (error) {
        const message = `The blocked sites are not saved: ${error.message}`;
        view.setMessage('site', message);
        return { ok: false, message };
      }
    }

    async function removeBlockedSite(site) {
      if (!sites.includes(site)) return { ok: false, message: '' };
      const next = sites.filter((item) => item !== site);
      try {
        await storage.sync.set({ blockedSites: next });
        sites = next;
        current.blockedSites = next;
        view.removeSiteRow(site);
        view.setMessage('site', '');
        return { ok: true, sites: [...sites], message: '' };
      } catch (error) {
        const message = `The blocked sites are not saved: ${error.message}`;
        view.setMessage('site', message);
        return { ok: false, message };
      }
    }

    async function clearSiteSizes() {
      // Shares the 'siteSizes' lock name with lib/background.js so resizing a popup cannot race with clearing.
      await locks.request('siteSizes', () => storage.local.set({ siteSizes: {} }));
      const message = 'Remembered sizes cleared.';
      view.setMessage('sizesCleared', message);
      return message;
    }

    async function exportJson() {
      // A number that was just typed waits for its timer.
      await flush();
      return JSON.stringify(await readStored(), null, 2);
    }

    // Stores the settings in this text and gives what to tell about that.
    async function importJson(text) {
      await flush();
      const { values, invalid } = parseSettings(text) ?? {};
      let message;
      if (!values) {
        message = 'Nothing is imported: this is not a file with settings of Poplet.';
      } else {
        const shared = sharedHotkey({ ...await readStored(), ...values });
        if (shared) {
          message = `Nothing is imported: two actions would have the hotkey ${shared}.`;
        } else {
          try {
            await storage.sync.set(values);
            message = invalid.length
              ? `Settings imported, except those without a valid value: ${invalid.join(', ')}.`
              : 'Settings imported.';
          } catch (error) {
            message = `Nothing is imported: ${error.message}`;
          }
        }
      }
      view.setMessage('file', message);
      return message;
    }

    return {
      addBlockedSite,
      addEngine,
      clearHotkey,
      clearSiteSizes,
      editEngine,
      exportJson,
      flush,
      handleHotkeyKey,
      importJson,
      isUnsaved,
      moveEngine,
      removeBlockedSite,
      removeEngine,
      resetHotkey,
      setHotkey,
      setSetting,
      startEditing,
      stopEditing,
      sync,
    };
  }

  const api = { INVALID_HOTKEY_MESSAGE, createOptions };
  (globalThis.Poplet ??= {}).options = api;
  if (typeof module === 'object') module.exports = api;
})();
