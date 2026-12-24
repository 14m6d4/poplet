const form = document.getElementById('settings');

async function showSettings() {
  const settings = readSettings(await chrome.storage.sync.get());
  for (const control of form.querySelectorAll('[name]')) {
    if (control.type === 'checkbox') control.checked = settings[control.name];
    else control.value = settings[control.name];
  }
}

form.addEventListener('change', ({ target }) => {
  chrome.storage.sync.set({ [target.name]: target.type === 'checkbox' ? target.checked : target.value });
});

form.addEventListener('keydown', (event) => {
  if (!event.target.matches('.hotkey input')) return;
  const hotkey = hotkeyOf(event);
  if (hotkey) {
    event.preventDefault();
    setHotkey(event.target, hotkey);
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
  if (area === 'sync') showSettings();
});

showSettings();
