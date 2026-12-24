importScripts('lib/url.js', 'lib/settings.js', 'lib/state.js', 'lib/placement.js');

const DEFAULT_SIZE = { width: 900, height: 900 };

// The browser stops this worker when it is idle: register every listener here at the top level,
// and keep state in chrome.storage, never in a global.
chrome.runtime.onMessage.addListener((message, sender) => {
  if (message.type === 'open' && isWebUrl(message.url)) openPopup({ url: message.url }, 'link', sender.tab);
});

chrome.windows.onRemoved.addListener((windowId) => {
  updatePopups(({ [windowId]: closed, ...others }) => others);
});

chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId !== chrome.windows.WINDOW_ID_NONE) onFocus(windowId);
});

async function onFocus(windowId) {
  // First of all, so that a popup which is still opening is not among them.
  const popups = await getPopups();
  if ((await chrome.windows.get(windowId)).type === 'normal') await autoClose(popups);
}

async function autoClose(popups) {
  const settings = readSettings(await chrome.storage.sync.get());
  if (!settings.autoClose) return;
  for (const { id, state, tabs } of await chrome.windows.getAll({ populate: true })) {
    if (popups[id]?.kind !== 'link' || state === 'minimized') continue;
    if (settings.keepAudible && tabs.some((tab) => tab.audible)) continue;
    chrome.windows.remove(id);
  }
}

async function getPopups() {
  return (await chrome.storage.session.get({ popups: {} })).popups;
}

// Open popups by window id: { kind: 'link', sourceWindowId }. A popup that is not in here is foreign.
function updatePopups(change) {
  return updateStored(chrome.storage.session, 'popups', {}, change);
}

// Opens a popup that shows { url }, or takes over the live tab { tabId }.
async function openPopup(content, kind, sourceTab) {
  const [source, displays] = await Promise.all([
    chrome.windows.get(sourceTab.windowId),
    chrome.system.display.getInfo(),
  ]);
  const popup = await chrome.windows.create({
    ...content,
    type: 'popup',
    incognito: sourceTab.incognito,
    ...centreIn(displayOf(displays, source).workArea, DEFAULT_SIZE),
  });
  await updatePopups((popups) => ({ ...popups, [popup.id]: { kind, sourceWindowId: source.id } }));
}
