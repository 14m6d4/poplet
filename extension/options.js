(() => {
  const { SETTINGS } = globalThis.Poplet.settings;
  const { hotkeyOf } = globalThis.Poplet.hotkey;
  const { INVALID_HOTKEY_MESSAGE, createOptionsStore } = globalThis.Poplet.optionsStore;

  const form = document.getElementById('settings');
  const engineList = document.getElementById('engines');
  const siteInput = document.getElementById('site');
  const siteList = document.getElementById('sites');
  const importInput = document.getElementById('import');

  // The name of the control whose text the user is changing.
  let editing;
  // True while the list of engines is being replaced.
  let showing = false;

  const showSaveMessage = (text) => { document.getElementById('save-message').textContent = text; };
  const showHotkeyMessage = (text) => { document.getElementById('hotkey-message').textContent = text; };
  const showEngineMessage = (text) => { document.getElementById('engine-message').textContent = text; };
  const showSiteMessage = (text) => { document.getElementById('site-message').textContent = text; };
  const showFileMessage = (text) => { document.getElementById('file-message').textContent = text; };

  const store = createOptionsStore({
    storage: chrome.storage,
    locks: navigator.locks,
    onSaveResult(result) {
      if (result.failed) {
        // It can say that the refused hotkey is set.
        showHotkeyMessage('');
        showSaveMessage(result.message);
        showSettings(result.keys);
      } else {
        showSaveMessage('');
      }
    },
  });

  async function showSettings(names) {
    const settings = await store.load();
    for (const control of form.querySelectorAll('[name]')) {
      if (!names.includes(control.name) || store.isUnsaved(control.name) || control.name === editing) continue;
      if (control.name === 'engines') showEngines(settings.engines);
      else if (control.name === 'blockedSites') showSites(settings.blockedSites);
      else if (control.type === 'checkbox') control.checked = settings[control.name];
      else control.value = settings[control.name];
    }
  }

  form.addEventListener('input', ({ target }) => { if (target.name) editing = target.name; });

  form.addEventListener('focusout', ({ target }) => {
    if (target.name !== editing || !target.validity.valid) return;
    // Without a change event the text is the old one again, and the setting can have a new value by now.
    editing = undefined;
    showSettings([target.name]);
  });

  form.addEventListener('change', ({ target }) => {
    if (showing) return;
    // The fields of an engine have no setting of their own: the list is one.
    if (target.closest('#engines')) return saveEngines();
    if (target === siteInput) return;
    if (target === importInput) return importSettings();
    if (!target.reportValidity()) return;
    editing = undefined;
    const value = { checkbox: target.checked, number: target.valueAsNumber }[target.type] ?? target.value;
    // A held arrow key changes a number at every step, and the browser refuses more than 120 writes in a minute.
    store.setSetting(target.name, value, { debounceMs: target.type === 'number' ? 500 : 0 });
  });

  // Also when the page closes, before the timer ends.
  document.addEventListener('visibilitychange', () => { store.flush(); });

  document.getElementById('clear-sizes').addEventListener('click', async () => {
    document.getElementById('sizes-cleared').textContent = await store.clearSiteSizes();
  });

  form.addEventListener('keydown', (event) => {
    // A held Enter would press the button, and write, again and again.
    if (event.repeat && event.key === 'Enter' && event.target.matches('button')) return event.preventDefault();
    if (!event.target.matches('.hotkey input')) return;
    const hotkey = hotkeyOf(event);
    if (hotkey) {
      event.preventDefault();
      // Every one is a write, and the browser refuses more than 120 in a minute.
      if (!event.repeat) setHotkey(event.target, hotkey);
    } else if (event.key.length === 1) {
      showHotkeyMessage(INVALID_HOTKEY_MESSAGE);
    }
  });

  form.addEventListener('click', ({ target }) => {
    if (!target.matches('.hotkey button')) return;
    const input = target.closest('.hotkey').querySelector('input');
    setHotkey(input, target.value === 'reset' ? store.defaultHotkey(input.name) : '');
  });

  function setHotkey(input, hotkey) {
    const inputs = [...form.querySelectorAll('.hotkey input')];
    const current = Object.fromEntries(inputs.map((field) => [field.name, field.value]));
    const labels = Object.fromEntries(inputs.map((field) => [field.name, `“${field.closest('.hotkey').querySelector('legend').textContent}”`]));
    const result = store.checkHotkey(input.name, hotkey, current, labels);
    showHotkeyMessage(result.message);
    if (!result.ok) return;
    input.value = result.hotkey;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // Every row keeps the engine it was last saved as, which a row that cannot be saved stays at.
  function engineRow(engine) {
    const row = document.getElementById('engine').content.firstElementChild.cloneNode(true);
    row.querySelector('.name').value = engine?.name ?? '';
    row.querySelector('.url').value = engine?.url ?? '';
    row.saved = engine;
    return row;
  }

  const savedEngines = () => [...engineList.children].map(({ saved }) => saved).filter(Boolean);

  function showEngines(engines) {
    // Not after a write of this page: that would take the focus, and a row that is not saved yet.
    if (JSON.stringify(engines) === JSON.stringify(savedEngines())) return;
    // Taking out a field that is being typed in fires its change, which would save the old list over this one.
    showing = true;
    engineList.replaceChildren(...engines.map(engineRow));
    showing = false;
    numberEngines();
  }

  function numberEngines() {
    [...engineList.children].forEach((row, index) => { row.querySelector('legend').textContent = `Engine ${index + 1}`; });
  }

  async function saveEngines() {
    const rows = [...engineList.children];
    const result = await store.saveEngines(rows.map((row) => ({
      name: row.querySelector('.name').value,
      url: row.querySelector('.url').value,
      saved: row.saved,
    })));
    rows.forEach((row, index) => { row.saved = result.rows[index].saved; });
    showEngineMessage(result.message);
  }

  form.elements.engines.addEventListener('click', ({ target }) => {
    if (!target.matches('button')) return;
    const row = target.closest('li');
    let focus = target;
    if (target.value === 'add') {
      engineList.append(engineRow());
      focus = engineList.lastElementChild.querySelector('input');
    } else if (target.value === 'remove') {
      const next = row.nextElementSibling ?? row.previousElementSibling;
      focus = next?.querySelector('[value="remove"]') ?? form.elements.engines.querySelector('[value="add"]');
      row.remove();
    } else if (target.value === 'up') {
      row.previousElementSibling?.before(row);
    } else {
      row.nextElementSibling?.after(row);
    }
    numberEngines();
    // A new row has nothing to save yet.
    if (target.value !== 'add') saveEngines();
    // Moving a row takes the focus from its button.
    focus.focus();
  });

  const shownSites = () => [...siteList.children].map((row) => row.dataset.site);

  function siteRow(site) {
    const row = document.createElement('li');
    row.dataset.site = site;
    const button = Object.assign(document.createElement('button'), { type: 'button', value: 'remove', textContent: 'Remove' });
    button.setAttribute('aria-label', `Remove ${site}`);
    row.append(site, ' ', button);
    return row;
  }

  function showSites(sites) {
    // Not after a write of this page: that would take the focus.
    if (JSON.stringify(sites) !== JSON.stringify(shownSites())) siteList.replaceChildren(...sites.map(siteRow));
  }

  async function addSite() {
    const result = await store.addBlockedSite(siteInput.value, shownSites());
    siteInput.focus();
    if (result.site && !shownSites().includes(result.site)) {
      siteList.append(siteRow(result.site));
      siteInput.value = '';
    }
    showSiteMessage(result.message);
  }

  form.elements.blockedSites.addEventListener('click', async ({ target }) => {
    if (target.value === 'add') return addSite();
    if (target.value !== 'remove') return;
    const row = target.closest('li');
    const next = row.nextElementSibling ?? row.previousElementSibling;
    row.remove();
    (next?.querySelector('button') ?? siteInput).focus();
    showSiteMessage((await store.saveBlockedSites(shownSites())).message);
  });

  siteInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing) addSite();
  });

  document.getElementById('export').addEventListener('click', async () => {
    const href = URL.createObjectURL(new Blob([await store.exportJson()], { type: 'application/json' }));
    Object.assign(document.createElement('a'), { href, download: 'poplet-settings.json' }).click();
    URL.revokeObjectURL(href);
  });

  async function importSettings() {
    const [file] = importInput.files;
    if (!file) return;
    const text = await file.text();
    // Choosing the same file again is a change then.
    importInput.value = '';
    showFileMessage(await store.importJson(text));
  }

  form.addEventListener('submit', (event) => event.preventDefault());

  // Only what changed, or a number that is being typed in another field would be lost.
  chrome.storage.sync.onChanged.addListener((changes) => showSettings(Object.keys(changes)));

  showSettings(Object.keys(SETTINGS));
})();
