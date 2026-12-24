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

form.addEventListener('submit', (event) => event.preventDefault());

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync') showSettings();
});

showSettings();
