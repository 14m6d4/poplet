importScripts('lib/url.js', 'lib/state.js', 'lib/placement.js', 'lib/settings.js');

// The browser stops this worker when it is idle: register every listener here at the top level,
// and keep state in chrome.storage, never in a global.
chrome.runtime.onMessage.addListener((message, sender) => {
  if (message.type === 'open' && isWebUrl(message.url)) openPopup({ url: message.url }, 'link', sender.tab, message.pointer);
});

chrome.windows.onRemoved.addListener((windowId) => {
  updatePopups(({ [windowId]: closed, ...others }) => others);
});

chrome.windows.onBoundsChanged.addListener(rememberSize);

// Open popups by window id: { kind: 'link', sourceWindowId, width, height }. The size is the one
// Poplet or the user gave it last, without maximizing or snapping. A popup that is not in here is foreign.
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
  const { siteSizes = {} } = settings.rememberSize === 'site' ? await chrome.storage.local.get('siteSizes') : {};
  const size = siteSizes[hostnameOf(content.url ?? sourceTab.url)]
    ?? { width: settings.defaultWidth, height: settings.defaultHeight };
  const popup = await chrome.windows.create({
    ...content,
    type: 'popup',
    incognito: sourceTab.incognito,
    ...place(workArea, size, settings.position, pointer),
  });
  await updatePopups((popups) => ({ ...popups, [popup.id]: { kind, sourceWindowId: source.id, width: popup.width, height: popup.height } }));
}

// Saves the size of a popup that the user resized, by the site it shows or as the default size.
async function rememberSize({ id, type, width, height }) {
  if (type !== 'popup') return;
  const [tab] = await chrome.tabs.query({ windowId: id });
  // A drag reports every step: wait until the popup keeps its size.
  // shortcut: a popup closed within this time is not saved, keep the last step in its record if that matters.
  await new Promise((resolve) => setTimeout(resolve, 300));
  const popup = await chrome.windows.get(id).catch(() => undefined);
  if (popup?.width !== width || popup.height !== height) return;

  const { workArea } = displayOf(await chrome.system.display.getInfo(), popup);
  let resized = false;
  await updatePopups((popups) => {
    resized = id in popups && isResize(popups[id], popup, workArea);
    return resized ? { ...popups, [id]: { ...popups[id], width, height } } : popups;
  });
  if (!resized) return;

  const settings = await getSettings();
  const hostname = hostnameOf(tab.url || tab.pendingUrl);
  if (settings.rememberSize === 'one') {
    await chrome.storage.sync.set({ defaultWidth: Math.max(width, MIN_SIZE), defaultHeight: Math.max(height, MIN_SIZE) });
  } else if (settings.rememberSize === 'site' && !popup.incognito && hostname) {
    await updateStored(chrome.storage.local, 'siteSizes', {}, (sizes) => ({ ...sizes, [hostname]: { width, height } }));
  }
}
