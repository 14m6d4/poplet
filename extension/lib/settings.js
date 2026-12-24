const isBoolean = (value) => typeof value === 'boolean';
const isOneOf = (...values) => (value) => values.includes(value);
const isIntegerFrom = (min, max = Infinity) => (value) => Number.isInteger(value) && value >= min && value <= max;

// No browser window is much smaller than this.
const MIN_SIZE = 200;

// Each setting is its own key in storage.sync, so one invalid value never affects another.
const SETTINGS = {
  modifierClick: { fallback: true, isValid: isBoolean },
  modifier: { fallback: 'shift', isValid: isOneOf('shift', 'ctrl', 'alt') },
  position: {
    fallback: 'pointer',
    isValid: isOneOf('pointer', 'centre', 'top', 'bottom', 'left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right'),
  },
  rememberSize: { fallback: 'site', isValid: isOneOf('site', 'one', 'off') },
  defaultWidth: { fallback: 900, isValid: isIntegerFrom(MIN_SIZE) },
  defaultHeight: { fallback: 900, isValid: isIntegerFrom(MIN_SIZE) },
  dim: { fallback: true, isValid: isBoolean },
  dimAmount: { fallback: 20, isValid: isIntegerFrom(0, 100) },
};

function readSettings(stored) {
  return Object.fromEntries(Object.entries(SETTINGS).map(
    ([name, { fallback, isValid }]) => [name, isValid(stored[name]) ? stored[name] : fallback]));
}

if (typeof module === 'object') module.exports = { readSettings };
