(() => {
  const { createOptions } = globalThis.Poplet.options;

  const form = document.getElementById('settings');
  const engineList = document.getElementById('engines');
  const siteInput = document.getElementById('site');
  const siteList = document.getElementById('sites');
  const importInput = document.getElementById('import');
  const messages = {
    save: document.getElementById('save-message'),
    hotkey: document.getElementById('hotkey-message'),
    engine: document.getElementById('engine-message'),
    site: document.getElementById('site-message'),
    file: document.getElementById('file-message'),
    sizesCleared: document.getElementById('sizes-cleared'),
  };

  // True while the list of engines is being replaced so tearing down a focused field fires no edit.
  let renderingEngines = false;

  const numberEngines = () => {
    [...engineList.children].forEach((row, index) => { row.querySelector('legend').textContent = `Engine ${index + 1}`; });
  };

  function engineRow(engine) {
    const row = document.getElementById('engine').content.firstElementChild.cloneNode(true);
    row.querySelector('.name').value = engine?.name ?? '';
    row.querySelector('.url').value = engine?.url ?? '';
    return row;
  }

  function siteRow(site) {
    const row = document.createElement('li');
    row.dataset.site = site;
    const button = Object.assign(document.createElement('button'), { type: 'button', value: 'remove', textContent: 'Remove' });
    button.setAttribute('aria-label', `Remove ${site}`);
    row.append(site, ' ', button);
    return row;
  }

  const hotkeyLabels = Object.fromEntries(
    [...form.querySelectorAll('.hotkey input')].map((input) => [
      input.name,
      `“${input.closest('.hotkey').querySelector('legend').textContent}”`,
    ]),
  );

  const options = createOptions({
    storage: chrome.storage,
    locks: navigator.locks,
    hotkeyLabels,
    view: {
      setField(name, value) {
        const control = form.elements[name];
        if (!control) return;
        if (control.type === 'checkbox') control.checked = value;
        else control.value = value;
      },
      setEngines(rows) {
        renderingEngines = true;
        engineList.replaceChildren(...rows.map(engineRow));
        renderingEngines = false;
        numberEngines();
      },
      addEngineRow() {
        engineList.append(engineRow());
        numberEngines();
        engineList.lastElementChild.querySelector('input').focus();
      },
      moveEngineRow(index, delta) {
        const row = engineList.children[index];
        if (!row) return;
        if (delta < 0) row.previousElementSibling?.before(row);
        else row.nextElementSibling?.after(row);
        numberEngines();
        // Moving a row takes the focus from its button.
        row.querySelector(delta < 0 ? '[value="up"]' : '[value="down"]')?.focus();
      },
      removeEngineRow(index) {
        const row = engineList.children[index];
        if (!row) return;
        const next = row.nextElementSibling ?? row.previousElementSibling;
        const focus = next?.querySelector('[value="remove"]') ?? form.elements.engines.querySelector('[value="add"]');
        row.remove();
        numberEngines();
        focus?.focus();
      },
      setSites(sites) {
        siteList.replaceChildren(...sites.map(siteRow));
      },
      addSiteRow(site) {
        siteList.append(siteRow(site));
        siteInput.value = '';
      },
      removeSiteRow(site) {
        const row = [...siteList.children].find((item) => item.dataset.site === site);
        if (!row) return;
        const next = row.nextElementSibling ?? row.previousElementSibling;
        row.remove();
        (next?.querySelector('button') ?? siteInput).focus();
      },
      setMessage(kind, text) {
        if (messages[kind]) messages[kind].textContent = text;
      },
    },
  });

  form.addEventListener('input', ({ target }) => { if (target.name) options.startEditing(target.name); });
  form.addEventListener('focusout', ({ target }) => { if (target.name) options.stopEditing(target.name, target.validity.valid); });

  form.addEventListener('change', ({ target }) => {
    if (renderingEngines) return;
    const row = target.closest('#engines > li');
    if (row) {
      const index = [...engineList.children].indexOf(row);
      return options.editEngine(index, {
        name: row.querySelector('.name').value,
        url: row.querySelector('.url').value,
      });
    }
    if (target === siteInput) return;
    if (target === importInput) {
      const [file] = importInput.files;
      if (!file) return;
      return file.text().then((text) => {
        // Choosing the same file again is a change then.
        importInput.value = '';
        return options.importJson(text);
      });
    }
    if (!target.reportValidity()) return;
    const value = { checkbox: target.checked, number: target.valueAsNumber }[target.type] ?? target.value;
    // A held arrow key changes a number at every step, and the browser refuses more than 120 writes in a minute.
    options.setSetting(target.name, value, { debounceMs: target.type === 'number' ? 500 : 0 });
  });

  // Also when the page closes, before the timer ends.
  document.addEventListener('visibilitychange', () => { options.flush(); });

  document.getElementById('clear-sizes').addEventListener('click', () => { options.clearSiteSizes(); });

  form.addEventListener('keydown', (event) => {
    // A held Enter would press the button, and write, again and again.
    if (event.repeat && event.key === 'Enter' && event.target.matches('button')) return event.preventDefault();
    if (!event.target.matches('.hotkey input')) return;
    if (options.handleHotkeyKey(event.target.name, event)) event.preventDefault();
  });

  form.addEventListener('click', ({ target }) => {
    if (!target.matches('.hotkey button')) return;
    const input = target.closest('.hotkey').querySelector('input');
    if (target.value === 'reset') options.resetHotkey(input.name);
    else options.clearHotkey(input.name);
  });

  form.elements.engines.addEventListener('click', ({ target }) => {
    if (!target.matches('button')) return;
    if (target.value === 'add') return options.addEngine();
    const index = [...engineList.children].indexOf(target.closest('li'));
    if (target.value === 'remove') options.removeEngine(index);
    else options.moveEngine(index, target.value === 'up' ? -1 : 1);
  });

  const addSite = async () => {
    await options.addBlockedSite(siteInput.value);
    siteInput.focus();
  };

  form.elements.blockedSites.addEventListener('click', ({ target }) => {
    if (target.value === 'add') return addSite();
    if (target.value === 'remove') options.removeBlockedSite(target.closest('li').dataset.site);
  });

  siteInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing) addSite();
  });

  document.getElementById('export').addEventListener('click', async () => {
    const href = URL.createObjectURL(new Blob([await options.exportJson()], { type: 'application/json' }));
    Object.assign(document.createElement('a'), { href, download: 'poplet-settings.json' }).click();
    URL.revokeObjectURL(href);
  });

  form.addEventListener('submit', (event) => event.preventDefault());

  // Only what changed, or a number that is being typed in another field would be lost.
  chrome.storage.sync.onChanged.addListener((changes) => options.sync(Object.keys(changes)));

  options.sync();
})();
