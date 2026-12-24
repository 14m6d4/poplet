importScripts('lib/url.js', 'lib/settings.js', 'lib/state.js', 'lib/placement.js');

const DEFAULT_SIZE = { width: 900, height: 900 };

// The browser stops this worker when it is idle: register every listener here at the top level,
// and keep state in chrome.storage, never in a global.
chrome.runtime.onMessage.addListener((message, sender) => {
  if (message.type === 'open' && isWebUrl(message.url)) openPopup({ url: message.url }, 'link', sender.tab);
  if (message.type === 'hotkeyToggle') toggle(sender.tab);
});

chrome.windows.onRemoved.addListener((windowId) => {
  updatePopups(({ [windowId]: closed, ...others }) => others);
});

// Open popups by window id: { kind: 'link', sourceWindowId }. A popup that is not in here is foreign.
function updatePopups(change) {
  return updateStored(chrome.storage.session, 'popups', {}, change);
}

async function toggle(tab) {
  if (!await promote(tab)) await openPage(tab);
}

// Turns a tab of a normal window into a page popup.
async function openPage(tab) {
  if ((await chrome.windows.get(tab.windowId)).type !== 'normal') return;
  await openPopup({ tabId: tab.id }, 'page', tab);
}

// Moves the tab of a popup into a normal window. Resolves false when the tab is not in a popup.
async function promote(tab) {
  // Taking the record out first makes sure a popup is promoted only once.
  let popup;
  await updatePopups(({ [tab.windowId]: taken, ...others }) => {
    popup = taken;
    return others;
  });
  if (!popup) return false;
  await chrome.tabs.move(tab.id, { windowId: popup.sourceWindowId, index: -1 });
  await chrome.tabs.update(tab.id, { active: true });
  await chrome.windows.update(popup.sourceWindowId, { focused: true });
  return true;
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
