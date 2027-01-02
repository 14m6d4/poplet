(() => {
  const { engineError } = typeof require === 'function' ? require('./url.js') : globalThis.Poplet.url;
  const { siteOf } = typeof require === 'function' ? require('./site.js') : globalThis.Poplet.site;
  const { SETTINGS, parseSettings, readSettings } = typeof require === 'function' ? require('./settings.js') : globalThis.Poplet.settings;
  const { sharedHotkey } = typeof require === 'function' ? require('./hotkey.js') : globalThis.Poplet.hotkey;
  const { updateStored } = typeof require === 'function' ? require('./state.js') : globalThis.Poplet.state;

  const INVALID_HOTKEY_MESSAGE = 'A hotkey needs Ctrl, Alt or Meta, or is a function key. Ctrl and Alt together are not possible: Windows sends them for AltGr.';

  function createOptionsStore({
    storage,
    locks = globalThis.navigator?.locks,
    clock = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id) },
    onSaveResult = () => {},
  }) {
    // Save state: pending edits waiting to flush, and counts of keys currently in flight in storage.sync.set.
    let pending = {};
    const inFlight = new Map();
    let saveTimer;
    let saveQueue = Promise.resolve();

    function releaseInFlight(keys) {
      for (const key of keys) {
        const next = (inFlight.get(key) ?? 1) - 1;
        if (next > 0) inFlight.set(key, next);
        else inFlight.delete(key);
      }
    }

    async function load() {
      return readSettings(await storage.sync.get());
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
          const result = { saved: true, keys, message: '' };
          onSaveResult(result);
          return result;
        } catch (error) {
          releaseInFlight(keys);
          const result = { saved: false, keys, failed: true, message: `The change is not saved: ${error.message}` };
          onSaveResult(result);
          return result;
        }
      });
      saveQueue = run.then(() => {}, () => {});
      return run;
    }

    function setSetting(name, value, { debounceMs = 0 } = {}) {
      pending[name] = value;
      clock.clearTimeout(saveTimer);
      if (debounceMs > 0) {
        saveTimer = clock.setTimeout(() => { flush(); }, debounceMs);
        return undefined;
      }
      return flush();
    }

    function isUnsaved(name) {
      return name in pending || inFlight.has(name);
    }

    function checkHotkey(name, hotkey, currentHotkeys, labels) {
      const taken = hotkey && Object.keys(currentHotkeys).find((other) => other !== name && currentHotkeys[other] === hotkey);
      if (taken) return { ok: false, message: `${hotkey} is already the hotkey for ${labels[taken]}.` };
      return {
        ok: true,
        hotkey,
        message: hotkey ? `The hotkey for ${labels[name]} is now ${hotkey}.` : `${labels[name]} has no hotkey now.`,
      };
    }

    function defaultHotkey(name) {
      return SETTINGS[name].fallback;
    }

    async function saveEngines(rows) {
      let message = '';
      const updated = rows.map((row, index) => {
        const engine = { name: row.name.trim(), url: row.url.trim() };
        const error = engineError(engine);
        if (error) {
          message ||= `Engine ${index + 1} is not saved: ${error}.`;
          return { ...row };
        }
        return { ...row, saved: engine };
      });
      if (!rows.length) message = 'With no engine, selected text cannot be searched.';
      const engines = updated.map(({ saved }) => saved).filter(Boolean);
      try {
        // The browser refuses a list of more than 8 KB.
        await storage.sync.set({ engines });
        return { ok: true, message, rows: updated, engines };
      } catch (error) {
        return { ok: false, message: `The engines are not saved: ${error.message}`, rows: updated, engines };
      }
    }

    async function saveBlockedSites(sites) {
      try {
        // The browser refuses a list of more than 8 KB.
        await storage.sync.set({ blockedSites: sites });
        return { ok: true, message: '' };
      } catch (error) {
        return { ok: false, message: `The blocked sites are not saved: ${error.message}` };
      }
    }

    async function addBlockedSite(raw, currentSites) {
      const site = siteOf(raw);
      if (!site) return { ok: false, message: `“${raw}” is not a hostname, such as example.com.` };
      if (currentSites.includes(site)) return { ok: false, message: `${site} is already in the list.` };
      const sites = [...currentSites, site];
      const saved = await saveBlockedSites(sites);
      return saved.ok ? { ok: true, site, sites, message: `${site} is blocked.` } : { ok: false, site, sites, message: saved.message };
    }

    async function clearSiteSizes() {
      await updateStored(storage.local, 'siteSizes', {}, () => ({}), locks);
      return 'Remembered sizes cleared.';
    }

    async function exportJson() {
      // A number that was just typed waits for its timer.
      await flush();
      return JSON.stringify(await load(), null, 2);
    }

    // Stores the settings in this text and gives what to tell about that.
    async function importJson(text) {
      await flush();
      const { values, invalid } = parseSettings(text) ?? {};
      if (!values) return 'Nothing is imported: this is not a file with settings of Poplet.';
      const shared = sharedHotkey({ ...await load(), ...values });
      if (shared) return `Nothing is imported: two actions would have the hotkey ${shared}.`;
      try {
        await storage.sync.set(values);
      } catch (error) {
        return `Nothing is imported: ${error.message}`;
      }
      return invalid.length ? `Settings imported, except those without a valid value: ${invalid.join(', ')}.` : 'Settings imported.';
    }

    return {
      addBlockedSite,
      checkHotkey,
      clearSiteSizes,
      defaultHotkey,
      exportJson,
      flush,
      importJson,
      isUnsaved,
      load,
      saveBlockedSites,
      saveEngines,
      setSetting,
    };
  }

  const api = { INVALID_HOTKEY_MESSAGE, createOptionsStore };
  (globalThis.Poplet ??= {}).optionsStore = api;
  if (typeof module === 'object') module.exports = api;
})();
