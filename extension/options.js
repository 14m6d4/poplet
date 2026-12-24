const form = document.getElementById('settings');

// Changed settings that are not stored yet.
let unsaved = {};
let saveTimer;
// The name of the control whose text the user is changing.
let editing;

async function showSettings(names) {
  const settings = readSettings(await chrome.storage.sync.get());
  for (const control of form.querySelectorAll('[name]')) {
    if (!names.includes(control.name) || control.name in unsaved || control.name === editing) continue;
    if (control.type === 'checkbox') control.checked = settings[control.name];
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
  if (!target.reportValidity()) return;
  editing = undefined;
  const value = { checkbox: target.checked, number: target.valueAsNumber }[target.type] ?? target.value;
  unsaved[target.name] = value;
  clearTimeout(saveTimer);
  // A held arrow key changes a number at every step, and the browser refuses more than 120 writes in a minute.
  if (target.type === 'number') saveTimer = setTimeout(save, 500);
  else save();
});

function save() {
  chrome.storage.sync.set(unsaved);
  unsaved = {};
}

// Also when the page closes, before the timer ends.
document.addEventListener('visibilitychange', save);

document.getElementById('clear-sizes').addEventListener('click', async () => {
  await updateStored(chrome.storage.local, 'siteSizes', {}, () => ({}));
  document.getElementById('sizes-cleared').textContent = 'Remembered sizes cleared.';
});

form.addEventListener('keydown', (event) => {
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
  const taken = hotkey && [...form.querySelectorAll('.hotkey input')].find((other) => other !== input && other.value === hotkey);
  if (taken) {
    const action = taken.closest('.hotkey').querySelector('legend').textContent;
    return showHotkeyMessage(`${hotkey} is already the hotkey for “${action}”.`);
  }
  showHotkeyMessage('');
  input.value = hotkey;
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

function showHotkeyMessage(text) {
  document.getElementById('hotkey-message').textContent = text;
}

form.addEventListener('submit', (event) => event.preventDefault());

chrome.storage.onChanged.addListener((changes, area) => {
  // Only what changed, or a number that is being typed in another field would be lost.
  if (area === 'sync') showSettings(Object.keys(changes));
});

showSettings(Object.keys(SETTINGS));
