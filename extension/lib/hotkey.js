(() => {
  // The hotkey that a key event presses, written like 'Alt+P', or undefined when it cannot be a hotkey.
  function hotkeyOf(event) {
    const { key, code, ctrlKey, altKey, metaKey, shiftKey } = event;
    if (!ctrlKey && !altKey && !metaKey && !/^F\d+$/.test(code)) return undefined;
    if (['Control', 'Alt', 'Meta', 'Shift'].includes(key)) return undefined;
    // Windows reports AltGr as Ctrl and Alt together, so those two can never be told apart from it.
    if ((ctrlKey && altKey) || event.getModifierState('AltGraph')) return undefined;
    // The letter on the key. Where Alt, Shift or the layout makes it type something else, its position.
    const name = /^[a-z]$/i.test(key) ? key.toUpperCase() : code.replace(/^(Key|Digit)/, '');
    if (!name) return undefined;
    return [ctrlKey && 'Ctrl', altKey && 'Alt', metaKey && 'Meta', shiftKey && 'Shift', name].filter(Boolean).join('+');
  }

  // The name of the hotkey setting that holds this combination.
  function actionOf(settings, hotkey) {
    return Object.keys(settings).find((name) => name.startsWith('hotkey') && settings[name] === hotkey);
  }

  // Whether this key is a modifier of one of the hotkeys, so that its press can be the start of one.
  function startsHotkey(settings, key) {
    const modifier = { Control: 'Ctrl', Alt: 'Alt', Meta: 'Meta' }[key];
    return Boolean(modifier) && Object.keys(settings).some((name) => name.startsWith('hotkey') && settings[name].split('+').includes(modifier));
  }

  // A hotkey that two actions have, or undefined.
  function sharedHotkey(settings) {
    const hotkeys = Object.keys(settings).filter((name) => name.startsWith('hotkey')).map((name) => settings[name]).filter(Boolean);
    return hotkeys.find((hotkey, index) => hotkeys.indexOf(hotkey) !== index);
  }

  const api = { actionOf, hotkeyOf, sharedHotkey, startsHotkey };
  (globalThis.Poplet ??= {}).hotkey = api;
  if (typeof module === 'object') module.exports = api;
})();
