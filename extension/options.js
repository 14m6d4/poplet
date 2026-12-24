const form = document.getElementById('settings');

async function showSettings(names) {
  const settings = readSettings(await chrome.storage.sync.get());
  for (const control of form.querySelectorAll('[name]')) {
    if (!names.includes(control.name)) continue;
    if (control.type === 'checkbox') control.checked = settings[control.name];
    else control.value = settings[control.name];
  }
}

form.addEventListener('change', ({ target }) => {
  if (!target.reportValidity()) return;
  const value = { checkbox: target.checked, number: target.valueAsNumber }[target.type] ?? target.value;
  chrome.storage.sync.set({ [target.name]: value });
});

document.getElementById('clear-sizes').addEventListener('click', async () => {
  await updateStored(chrome.storage.local, 'siteSizes', {}, () => ({}));
  document.getElementById('sizes-cleared').textContent = 'Remembered sizes cleared.';
});

form.addEventListener('submit', (event) => event.preventDefault());

chrome.storage.onChanged.addListener((changes, area) => {
  // Only what changed, or a number that is being typed in another field would be lost.
  if (area === 'sync') showSettings(Object.keys(changes));
});

showSettings(Object.keys(SETTINGS));
