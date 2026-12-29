(() => {
  const { engineError } = typeof require === 'function' ? require('./url.js') : globalThis.Poplet.url;
  const { siteOf } = typeof require === 'function' ? require('./site.js') : globalThis.Poplet.site;

  const isBoolean = (value) => typeof value === 'boolean';
  const isOneOf = (...values) => (value) => values.includes(value);
  // As hotkeyOf writes them. An empty one is a hotkey the user cleared.
  const isHotkey = (value) => value === ''
    || (typeof value === 'string' && /^(((Ctrl|Alt)\+(Meta\+)?|Meta\+)(Shift\+)?[A-Z0-9]\w*|(Shift\+)?F\d+)$/.test(value));
  const isIntegerFrom = (min, max = Infinity) => (value) => Number.isInteger(value) && value >= min && value <= max;

  // An empty list is the user's choice: then nothing searches.
  const isEngineList = (value) => Array.isArray(value) && value.every((engine) => engine && !engineError(engine));

  // As siteOf writes them.
  const isSiteList = (value) => Array.isArray(value) && value.every((site) => site && siteOf(site) === site);

  // No browser window is much smaller than this.
  const MIN_SIZE = 200;

  // Each setting is its own key in storage.sync, so one invalid value never affects another.
  const SETTINGS = {
    modifierClick: { fallback: true, isValid: isBoolean },
    modifier: { fallback: 'shift', isValid: isOneOf('shift', 'ctrl', 'alt') },
    drag: { fallback: true, isValid: isBoolean },
    // The browser itself starts a drag after a few px, which can happen in a click.
    dragDistance: { fallback: 50, isValid: isIntegerFrom(10, 500) },
    doubleTap: { fallback: false, isValid: isBoolean },
    longPress: { fallback: false, isValid: isBoolean },
    // A shorter press would be an ordinary click.
    longPressMs: { fallback: 600, isValid: isIntegerFrom(200, 5000) },
    pinnedTabLinks: { fallback: false, isValid: isBoolean },
    blockedSites: { fallback: [], isValid: isSiteList },
    stripTracking: { fallback: false, isValid: isBoolean },
    duplicatePage: { fallback: false, isValid: isBoolean },
    promoteOnMaximize: { fallback: true, isValid: isBoolean },
    hotkeyToggle: { fallback: 'Alt+P', isValid: isHotkey },
    hotkeySearch: { fallback: 'Alt+S', isValid: isHotkey },
    hotkeyPin: { fallback: 'Alt+K', isValid: isHotkey },
    hotkeyReopen: { fallback: 'Alt+Z', isValid: isHotkey },
    engines: {
      fallback: [
        { name: 'Google', url: 'https://www.google.com/search?q=%s' },
        { name: 'Google Translate', url: 'https://translate.google.com/?sl=auto&text=%s&op=translate' },
      ],
      isValid: isEngineList,
    },
    contextMenu: { fallback: true, isValid: isBoolean },
    incognitoItem: { fallback: false, isValid: isBoolean },
    toolbarIcon: { fallback: 'options', isValid: isOneOf('options', 'page', 'search') },
    position: {
      fallback: 'centre',
      isValid: isOneOf('pointer', 'centre', 'top', 'bottom', 'left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right'),
    },
    rememberSize: { fallback: 'site', isValid: isOneOf('site', 'one', 'off') },
    defaultWidth: { fallback: 1200, isValid: isIntegerFrom(MIN_SIZE) },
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

  // The settings in the text of an exported file, and the names of those in it that have no valid value. Undefined when it
  // is not such a file.
  function parseSettings(text) {
    let file;
    try { file = JSON.parse(text); } catch { return undefined; }
    const names = Object.keys(SETTINGS).filter((name) => Object.hasOwn(file ?? {}, name));
    if (!names.length) return undefined;
    const valid = names.filter((name) => SETTINGS[name].isValid(file[name]));
    return {
      values: Object.fromEntries(valid.map((name) => [name, file[name]])),
      invalid: names.filter((name) => !valid.includes(name)),
    };
  }

  const api = { MIN_SIZE, SETTINGS, parseSettings, readSettings };
  (globalThis.Poplet ??= {}).settings = api;
  if (typeof module === 'object') module.exports = api;
})();
