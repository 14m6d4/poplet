importScripts('lib/url.js', 'lib/state.js', 'lib/placement.js', 'lib/settings.js');

// The browser stops this worker when it is idle: register every listener here at the top level,
// and keep state in chrome.storage, never in a global.
chrome.runtime.onMessage.addListener((message, sender) => {
  if (message.type === 'open' && isWebUrl(message.url)) openPopup({ url: message.url }, 'link', sender.tab, message.pointer);
});

chrome.windows.onRemoved.addListener((windowId) => {
  updatePopups(({ [windowId]: closed, ...others }) => others);
});

// Open popups by window id: { kind: 'link', sourceWindowId }. A popup that is not in here is foreign.
function updatePopups(change) {
  return updateStored(chrome.storage.session, 'popups', {}, change);
}

async function getSettings() {
  return readSettings(await chrome.storage.sync.get());
}

// Opens a popup that shows { url }, or takes over the live tab { tabId }. The pointer is the
// { x, y } on the screen where the trigger was, if it had one.
async function openPopup(content, kind, sourceTab, pointer) {
  const [source, displays, settings] = await Promise.all([
    chrome.windows.get(sourceTab.windowId),
    chrome.system.display.getInfo(),
    getSettings(),
  ]);
  const { workArea } = displayOf(displays, pointer ? { left: pointer.x, top: pointer.y, width: 0, height: 0 } : source);
  const size = { width: settings.defaultWidth, height: settings.defaultHeight };
  const popup = await chrome.windows.create({
    ...content,
    type: 'popup',
    incognito: sourceTab.incognito,
    ...place(workArea, size, settings.position, pointer),
  });
  await updatePopups((popups) => ({ ...popups, [popup.id]: { kind, sourceWindowId: source.id } }));
}
