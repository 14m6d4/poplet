importScripts('lib/url.js', 'lib/site.js', 'lib/settings.js', 'lib/state.js', 'lib/placement.js', 'lib/protocol.js', 'lib/background.js');

const bg = globalThis.Poplet.background.createBackground({
  windows: chrome.windows,
  tabs: chrome.tabs,
  display: chrome.system.display,
  storage: chrome.storage,
  contextMenus: chrome.contextMenus,
  action: chrome.action,
  runtime: chrome.runtime,
  extension: chrome.extension,
  locks: navigator.locks,
});

// The browser stops this worker when it is idle: register every listener here at the top level,
// and keep state in chrome.storage, never in a global.
chrome.runtime.onMessage.addListener((message, sender) => { bg.onMessage(message, sender); });
// Without a listener the browser breaks the connection at once. See dimAhead().
chrome.runtime.onConnect.addListener(() => {});
chrome.tabs.onRemoved.addListener((tabId, info) => { bg.onTabRemoved(tabId, info); });
chrome.windows.onRemoved.addListener((windowId) => { bg.onWindowRemoved(windowId); });
chrome.windows.onFocusChanged.addListener((windowId) => { bg.onWindowFocusChanged(windowId); });
chrome.tabs.onCreated.addListener((tab) => { bg.onTabCreated(tab); });
chrome.tabs.onAttached.addListener((tabId) => { bg.onTabAttached(tabId); });
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => { bg.onTabUpdated(tabId, changeInfo, tab); });
chrome.windows.onBoundsChanged.addListener((win) => { bg.onWindowBoundsChanged(win); });
chrome.contextMenus.onClicked.addListener((info, tab) => { bg.onContextMenuClicked(info, tab); });
chrome.action.onClicked.addListener((tab) => { bg.onActionClicked(tab); });
chrome.runtime.onInstalled.addListener(() => { bg.onInstalled(); });
chrome.runtime.onStartup.addListener(() => { bg.onStartup(); });
chrome.storage.sync.onChanged.addListener((changes) => { bg.onSyncStorageChanged(changes); });
chrome.storage.session.onChanged.addListener((changes) => { bg.onSessionStorageChanged(changes); });
