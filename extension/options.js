const form = document.getElementById('settings');

// Changed settings that are not stored yet.
let unsaved = {};
let saveTimer;
// The name of the control whose text the user is changing.
let editing;
// True while the list of engines is being replaced.
let showing = false;

async function showSettings(names) {
  const settings = readSettings(await chrome.storage.sync.get());
  for (const control of form.querySelectorAll('[name]')) {
    if (!names.includes(control.name) || control.name in unsaved || control.name === editing) continue;
    if (control.name === 'engines') showEngines(settings.engines);
    else if (control.name === 'blockedSites') showSites(settings.blockedSites);
    else if (control.type === 'checkbox') control.checked = settings[control.name];
    else control.value = settings[control.name];
  }
}

form.addEventListener('input', ({ target }) => { editing = target.name; });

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
  unsaved[target.name] = value;
  clearTimeout(saveTimer);
  // A held arrow key changes a number at every step, and the browser refuses more than 120 writes in a minute.
  if (target.type === 'number') saveTimer = setTimeout(save, 500);
  else save();
});

async function save() {
  const values = unsaved;
  unsaved = {};
  if (!Object.keys(values).length) return;
  showSaveMessage('');
  try {
    await chrome.storage.sync.set(values);
  } catch (error) {
    // It can say that the refused hotkey is set.
    showHotkeyMessage('');
    showSaveMessage(`The change is not saved: ${error.message}`);
    await showSettings(Object.keys(values));
  }
}

function showSaveMessage(text) {
  document.getElementById('save-message').textContent = text;
}

// Also when the page closes, before the timer ends.
document.addEventListener('visibilitychange', save);

document.getElementById('clear-sizes').addEventListener('click', async () => {
  await updateStored(chrome.storage.local, 'siteSizes', {}, () => ({}));
  document.getElementById('sizes-cleared').textContent = 'Remembered sizes cleared.';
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
    showHotkeyMessage('A hotkey needs Ctrl, Alt or Meta, or is a function key. Ctrl and Alt together are not possible: Windows sends them for AltGr.');
  }
});

form.addEventListener('click', ({ target }) => {
  if (!target.matches('.hotkey button')) return;
  const input = target.closest('.hotkey').querySelector('input');
  setHotkey(input, target.value === 'reset' ? SETTINGS[input.name].fallback : '');
});

function setHotkey(input, hotkey) {
  const nameOf = (field) => `“${field.closest('.hotkey').querySelector('legend').textContent}”`;
  const taken = hotkey && [...form.querySelectorAll('.hotkey input')].find((other) => other !== input && other.value === hotkey);
  if (taken) return showHotkeyMessage(`${hotkey} is already the hotkey for ${nameOf(taken)}.`);
  showHotkeyMessage(hotkey ? `The hotkey for ${nameOf(input)} is now ${hotkey}.` : `${nameOf(input)} has no hotkey now.`);
  input.value = hotkey;
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

function showHotkeyMessage(text) {
  document.getElementById('hotkey-message').textContent = text;
}

const engineList = document.getElementById('engines');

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

function saveEngines() {
  let message = '';
  [...engineList.children].forEach((row, index) => {
    const engine = { name: row.querySelector('.name').value.trim(), url: row.querySelector('.url').value.trim() };
    const error = engineError(engine);
    if (error) message ||= `Engine ${index + 1} is not saved: ${error}.`;
    else row.saved = engine;
  });
  if (!engineList.children.length) message = 'With no engine, selected text cannot be searched.';
  showEngineMessage(message);
  // The browser refuses a list of more than 8 KB.
  chrome.storage.sync.set({ engines: savedEngines() })
    .catch((error) => showEngineMessage(`The engines are not saved: ${error.message}`));
}

function showEngineMessage(text) {
  document.getElementById('engine-message').textContent = text;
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

const siteInput = document.getElementById('site');
const siteList = document.getElementById('sites');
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

function saveSites() {
  showSiteMessage('');
  // The browser refuses a list of more than 8 KB.
  chrome.storage.sync.set({ blockedSites: shownSites() })
    .catch((error) => showSiteMessage(`The blocked sites are not saved: ${error.message}`));
}

function showSiteMessage(text) {
  document.getElementById('site-message').textContent = text;
}

function addSite() {
  const site = siteOf(siteInput.value);
  siteInput.focus();
  if (!site) return showSiteMessage(`“${siteInput.value}” is not a hostname, such as example.com.`);
  if (shownSites().includes(site)) return showSiteMessage(`${site} is already in the list.`);
  siteList.append(siteRow(site));
  siteInput.value = '';
  saveSites();
  showSiteMessage(`${site} is blocked.`);
}

form.elements.blockedSites.addEventListener('click', ({ target }) => {
  if (target.value === 'add') addSite();
  if (target.value !== 'remove') return;
  const row = target.closest('li');
  const next = row.nextElementSibling ?? row.previousElementSibling;
  row.remove();
  (next?.querySelector('button') ?? siteInput).focus();
  saveSites();
});

siteInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.isComposing) addSite();
});

const importInput = document.getElementById('import');

document.getElementById('export').addEventListener('click', async () => {
  // A number that was just typed waits for its timer.
  await save();
  const settings = readSettings(await chrome.storage.sync.get());
  const href = URL.createObjectURL(new Blob([JSON.stringify(settings, null, 2)], { type: 'application/json' }));
  Object.assign(document.createElement('a'), { href, download: 'poplet-settings.json' }).click();
  URL.revokeObjectURL(href);
});

async function importSettings() {
  const [file] = importInput.files;
  if (!file) return;
  const text = await file.text();
  // Choosing the same file again is a change then.
  importInput.value = '';
  await save();
  showFileMessage(await importText(text));
}

// Stores the settings in this text and gives what to tell about that.
async function importText(text) {
  const { values, invalid } = parseSettings(text) ?? {};
  if (!values) return 'Nothing is imported: this is not a file with settings of Poplet.';
  const shared = sharedHotkey({ ...readSettings(await chrome.storage.sync.get()), ...values });
  if (shared) return `Nothing is imported: two actions would have the hotkey ${shared}.`;
  try {
    await chrome.storage.sync.set(values);
  } catch (error) {
    return `Nothing is imported: ${error.message}`;
  }
  return invalid.length ? `Settings imported, except those without a valid value: ${invalid.join(', ')}.` : 'Settings imported.';
}

function showFileMessage(text) {
  document.getElementById('file-message').textContent = text;
}

form.addEventListener('submit', (event) => event.preventDefault());

// Only what changed, or a number that is being typed in another field would be lost.
chrome.storage.sync.onChanged.addListener((changes) => showSettings(Object.keys(changes)));

showSettings(Object.keys(SETTINGS));
