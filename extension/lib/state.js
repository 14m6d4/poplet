// Reads a stored value, changes it and writes it back, one update of a key at a time.
function updateStored(area, key, fallback, change) {
  return navigator.locks.request(key, async () => {
    const { [key]: value = fallback } = await area.get(key);
    await area.set({ [key]: change(value) });
  });
}

if (typeof module === 'object') module.exports = { updateStored };
