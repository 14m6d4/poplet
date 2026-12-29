(() => {
  const { readSettings } = globalThis.Poplet.settings;
  const { createPageMessenger } = globalThis.Poplet.protocol;
  const { createPageDom } = globalThis.Poplet.pageDom;
  const { createTriggers } = globalThis.Poplet.triggers;
  const { createInPopup } = globalThis.Poplet.inPopup;
  const createDimmer = globalThis.Poplet.dim?.createDimmer;

  const state = { settings: undefined, inPopup: false, isPinnedTab: false };
  // Read-only readiness hook for E2E fixtures (ADR 0004).
  Object.defineProperty(globalThis.Poplet, 'pageState', {
    get: () => ({ settings: state.settings, inPopup: state.inPopup, isPinnedTab: state.isPinnedTab }),
    configurable: true,
  });

  const messenger = createPageMessenger(chrome.runtime);
  const dom = createPageDom();
  const getSettings = () => state.settings;
  const getState = () => state;

  const dimmer = createDimmer?.({ messenger, getSettings });
  createTriggers({ dom, messenger, getSettings, getState, dimAhead: () => dimmer?.dimAhead() });
  const inPopup = createInPopup({ dom, messenger, getSettings, state });

  async function loadSettings() {
    const before = state.settings;
    state.settings = readSettings(await chrome.storage.sync.get());
    // Ahead, because a click cannot wait for the answer.
    if (state.settings.pinnedTabLinks && !before?.pinnedTabLinks) inPopup.askIfInPopup();
  }

  loadSettings();
  // Not storage.onChanged: that sends each write of siteSizes, old map and new, to every frame of every tab.
  chrome.storage.sync.onChanged.addListener(() => loadSettings());
})();
