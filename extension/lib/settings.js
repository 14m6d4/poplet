const isBoolean = (value) => typeof value === 'boolean';
const isOneOf = (...values) => (value) => values.includes(value);
// As hotkeyOf writes them. An empty one is a hotkey the user cleared.
const isHotkey = (value) => value === ''
  || (typeof value === 'string' && /^(((Ctrl|Alt)\+(Meta\+)?|Meta\+)(Shift\+)?[A-Z0-9]\w*|(Shift\+)?F\d+)$/.test(value));

// Each setting is its own key in storage.sync, so one invalid value never affects another.
const SETTINGS = {
  modifierClick: { fallback: true, isValid: isBoolean },
  modifier: { fallback: 'shift', isValid: isOneOf('shift', 'ctrl', 'alt') },
  duplicatePage: { fallback: false, isValid: isBoolean },
  promoteOnMaximize: { fallback: true, isValid: isBoolean },
  hotkeyToggle: { fallback: 'Alt+P', isValid: isHotkey },
};

function readSettings(stored) {
  return Object.fromEntries(Object.entries(SETTINGS).map(
    ([name, { fallback, isValid }]) => [name, isValid(stored[name]) ? stored[name] : fallback]));
}

if (typeof module === 'object') module.exports = { readSettings };
