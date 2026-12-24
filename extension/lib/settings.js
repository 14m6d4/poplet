const isBoolean = (value) => typeof value === 'boolean';
const isOneOf = (...values) => (value) => values.includes(value);
// As hotkeyOf writes them. An empty one is a hotkey the user cleared.
const isHotkey = (value) => value === ''
  || (typeof value === 'string' && /^(((Ctrl|Alt)\+(Meta\+)?|Meta\+)(Shift\+)?[A-Z0-9]\w*|(Shift\+)?F\d+)$/.test(value));
const isIntegerFrom = (min, max = Infinity) => (value) => Number.isInteger(value) && value >= min && value <= max;

// No browser window is much smaller than this.
const MIN_SIZE = 200;

// Each setting is its own key in storage.sync, so one invalid value never affects another.
const SETTINGS = {
  modifierClick: { fallback: true, isValid: isBoolean },
  modifier: { fallback: 'shift', isValid: isOneOf('shift', 'ctrl', 'alt') },
  duplicatePage: { fallback: false, isValid: isBoolean },
  promoteOnMaximize: { fallback: true, isValid: isBoolean },
  hotkeyToggle: { fallback: 'Alt+P', isValid: isHotkey },
  hotkeyPin: { fallback: 'Alt+K', isValid: isHotkey },
  hotkeyReopen: { fallback: 'Alt+Z', isValid: isHotkey },
  position: {
    fallback: 'pointer',
    isValid: isOneOf('pointer', 'centre', 'top', 'bottom', 'left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right'),
  },
  rememberSize: { fallback: 'site', isValid: isOneOf('site', 'one', 'off') },
  defaultWidth: { fallback: 900, isValid: isIntegerFrom(MIN_SIZE) },
  defaultHeight: { fallback: 900, isValid: isIntegerFrom(MIN_SIZE) },
  dim: { fallback: true, isValid: isBoolean },
  dimAmount: { fallback: 20, isValid: isIntegerFrom(0, 100) },
  autoClose: { fallback: true, isValid: isBoolean },
  keepAudible: { fallback: true, isValid: isBoolean },
  closeOnEsc: { fallback: true, isValid: isBoolean },
};

function readSettings(stored) {
  return Object.fromEntries(Object.entries(SETTINGS).map(
    ([name, { fallback, isValid }]) => [name, isValid(stored[name]) ? stored[name] : fallback]));
}

if (typeof module === 'object') module.exports = { readSettings };
