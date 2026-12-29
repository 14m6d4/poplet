(() => {
  // Reads a stored value, changes it and writes it back, one update of a key at a time.
  function updateStored(area, key, fallback, change, locks = navigator.locks) {
    return locks.request(key, async () => {
      const { [key]: value = fallback } = await area.get(key);
      await area.set({ [key]: change(value) });
    });
  }

  const api = { updateStored };
  (globalThis.Poplet ??= {}).state = api;
  if (typeof module === 'object') module.exports = api;
})();
