(() => {
  const page = globalThis.Poplet.page.createPage({
    win: window,
    doc: document,
    runtime: chrome.runtime,
    storage: chrome.storage,
    domApi: chrome.dom,
    loc: location,
    pageOrigin: origin,
    canDim: location.protocol !== 'chrome-extension:',
  });

  // Read-only readiness hook for E2E fixtures (ADR 0004).
  Object.defineProperty(globalThis.Poplet, 'pageState', {
    get: () => page.getState(),
    configurable: true,
  });
})();
