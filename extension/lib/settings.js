const isBoolean = (value) => typeof value === 'boolean';
const isOneOf = (...values) => (value) => values.includes(value);

// Each setting is its own key in storage.sync, so one invalid value never affects another.
const SETTINGS = {
  modifierClick: { fallback: true, isValid: isBoolean },
  modifier: { fallback: 'shift', isValid: isOneOf('shift', 'ctrl', 'alt') },
  autoClose: { fallback: true, isValid: isBoolean },
  keepAudible: { fallback: true, isValid: isBoolean },
  closeOnEsc: { fallback: true, isValid: isBoolean },
};

function readSettings(stored) {
  return Object.fromEntries(Object.entries(SETTINGS).map(
    ([name, { fallback, isValid }]) => [name, isValid(stored[name]) ? stored[name] : fallback]));
}

if (typeof module === 'object') module.exports = { readSettings };
