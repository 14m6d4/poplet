importScripts('lib/url.js', 'lib/state.js', 'lib/placement.js');

const DEFAULT_SIZE = { width: 900, height: 900 };

// The browser stops this worker when it is idle: register every listener here at the top level,
// and keep state in chrome.storage, never in a global.
chrome.runtime.onMessage.addListener((message, sender) => {
  if (message.type === 'open' && isWebUrl(message.url)) openLinkPopup(message.url, sender.tab);
});

chrome.windows.onRemoved.addListener((windowId) => {
  updatePopups(({ [windowId]: closed, ...others }) => others);
});

// Open popups by window id: { kind: 'link', sourceWindowId }. A popup that is not in here is foreign.
function updatePopups(change) {
  return updateStored(chrome.storage.session, 'popups', {}, change);
}

async function openLinkPopup(url, sourceTab) {
  const [source, displays] = await Promise.all([
    chrome.windows.get(sourceTab.windowId),
    chrome.system.display.getInfo(),
  ]);
  const popup = await chrome.windows.create({
    url,
    type: 'popup',
    incognito: sourceTab.incognito,
    ...centreIn(displayOf(displays, source).workArea, DEFAULT_SIZE),
  });
  await updatePopups((popups) => ({ ...popups, [popup.id]: { kind: 'link', sourceWindowId: source.id } }));
}
