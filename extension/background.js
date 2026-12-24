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
  updateFocusOrder((ids) => ids.filter((id) => id !== windowId));
});

chrome.windows.onBoundsChanged.addListener(async ({ id, state }) => {
  if (state !== 'maximized' || !(await loadSettings()).promoteOnMaximize) return;
  const [tab] = await chrome.tabs.query({ windowId: id });
  if (tab) promote(tab);
});

chrome.contextMenus.onClicked.addListener(({ menuItemId }, tab) => {
  if (menuItemId === 'openPage') openPage(tab);
  if (menuItemId === 'promote') promote(tab);
});

// The browser keeps the context menu, with what is visible in it, while the worker is stopped and
// after a restart. It has no event before the menu opens, so the items follow the focused window.
chrome.runtime.onInstalled.addListener(async () => {
  await chrome.contextMenus.removeAll();
  chrome.contextMenus.create({ id: 'openPage', title: 'Open page in popup', contexts: ['page'], visible: false });
  chrome.contextMenus.create({
    id: 'promote',
    title: 'Move popup to a tab',
    contexts: ['page', 'selection', 'link', 'editable', 'image', 'video', 'audio'],
    visible: false,
  });
  updateMenu();
});
chrome.runtime.onStartup.addListener(() => updateMenu());
chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) return;
  updateMenu(windowId);
  updateFocusOrder((ids) => [windowId, ...ids.filter((id) => id !== windowId)]);
});
// A new popup gets the focus before its record is written.
chrome.storage.session.onChanged.addListener(({ popups }) => {
  if (popups) updateMenu();
});

// Offers what fits the focused window. Runs one at a time, so that the last change of focus wins.
function updateMenu(windowId) {
  return navigator.locks.request('menu', async () => {
    const { id, type } = await (windowId ? chrome.windows.get(windowId) : chrome.windows.getLastFocused());
    const { popups = {} } = await chrome.storage.session.get('popups');
    await chrome.contextMenus.update('openPage', { visible: type === 'normal' });
    await chrome.contextMenus.update('promote', { visible: id in popups });
  });
}

async function loadSettings() {
  return readSettings(await chrome.storage.sync.get());
}

// Open popups by window id: { kind: 'link' or 'page', sourceWindowId }. A popup that is not in here is foreign.
function updatePopups(change) {
  return updateStored(chrome.storage.session, 'popups', {}, change);
}

// Window ids, the last focused first. Windows not focused since the extension started are missing.
function updateFocusOrder(change) {
  return updateStored(chrome.storage.session, 'focusOrder', [], change);
}

async function toggle(tab) {
  if (!await promote(tab)) await openPage(tab);
}

// Turns a tab of a normal window into a page popup.
async function openPage(tab) {
  if ((await chrome.windows.get(tab.windowId)).type !== 'normal') return;
  const { duplicatePage } = await loadSettings();
  const { id } = duplicatePage ? await chrome.tabs.duplicate(tab.id) : tab;
  await openPopup({ tabId: id }, 'page', tab);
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
  const windowId = await homeOf(popup, tab.incognito);
  if (windowId === undefined) {
    await chrome.windows.create({ tabId: tab.id, incognito: tab.incognito });
  } else {
    await chrome.tabs.move(tab.id, { windowId, index: -1 });
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(windowId, { focused: true });
  }
  return true;
}

// The open window a promoted tab goes to: the source window, otherwise the last focused normal one.
async function homeOf({ sourceWindowId }, incognito) {
  const normal = { windowTypes: ['normal'] };
  const open = (await chrome.windows.getAll(normal))
    .filter((window) => window.incognito === incognito).map(({ id }) => id);
  if (open.includes(sourceWindowId)) return sourceWindowId;
  // The browser names only one window, and that one can be on the other side of incognito.
  const { focusOrder = [] } = await chrome.storage.session.get('focusOrder');
  const last = await chrome.windows.getLastFocused(normal).catch(() => undefined); // rejects when there is none
  return [...focusOrder, last?.id].find((id) => open.includes(id)) ?? open.at(-1);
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
