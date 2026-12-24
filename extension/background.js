importScripts('lib/url.js', 'lib/settings.js', 'lib/state.js', 'lib/placement.js');

// The browser stops this worker when it is idle: register every listener here at the top level,
// and keep state in chrome.storage, never in a global.
chrome.runtime.onMessage.addListener((message, sender) => {
  if (message.type === 'open' && isWebUrl(message.url)) openPopup({ url: message.url }, 'link', sender.tab, message.pointer);
  if (message.type === 'hotkeyToggle') toggle(sender.tab);
});

chrome.windows.onRemoved.addListener((windowId) => {
  updatePopups(({ [windowId]: closed, ...others }) => others);
  updateFocusOrder((ids) => ids.filter((id) => id !== windowId));
});

chrome.windows.onBoundsChanged.addListener(async ({ id }) => {
  if ((await settledWindow(id))?.state !== 'maximized' || !(await loadSettings()).promoteOnMaximize) return;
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
  updatePopups((popups) => Object.fromEntries(Object.entries(popups).map(
    ([id, popup]) => [id, popup.sourceWindowId === windowId ? { ...popup, dimmedTabId: undefined } : popup])));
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

// Dimming follows the record of open popups, so it ends however a popup leaves that record.
chrome.storage.session.onChanged.addListener(({ popups }) => {
  const { oldValue: before = {}, newValue: after = {} } = popups ?? {};
  for (const id of Object.keys({ ...before, ...after })) {
    if (before[id]?.dimmedTabId === after[id]?.dimmedTabId) continue;
    const tabId = before[id]?.dimmedTabId ?? after[id].dimmedTabId;
    setDimming(tabId, Object.values(after).some((popup) => popup.dimmedTabId === tabId));
  }
});

chrome.storage.sync.onChanged.addListener(async ({ dim, dimAmount }) => {
  if (!dim && !dimAmount) return;
  const { popups = {} } = await chrome.storage.session.get('popups');
  for (const { dimmedTabId } of Object.values(popups)) if (dimmedTabId) setDimming(dimmedTabId, true);
});

chrome.windows.onBoundsChanged.addListener(rememberSize);

// Open popups by window id: { kind: 'link' or 'page', sourceWindowId, width, height, dimmedTabId }.
// The size is the one Poplet or the user gave it last, without maximizing or snapping. dimmedTabId is
// the tab of the source page until the source window gets focus. A popup that is not in here is foreign.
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

// Opens a popup that shows { url }, or takes over the live tab { tabId }. The pointer is the
// { x, y } on the screen where the trigger was, if it had one.
async function openPopup(content, kind, sourceTab, pointer) {
  const [source, displays, settings] = await Promise.all([
    chrome.windows.get(sourceTab.windowId),
    chrome.system.display.getInfo(),
    loadSettings(),
  ]);
  const { workArea } = displayOf(displays, pointer ? { left: pointer.x, top: pointer.y, width: 0, height: 0 } : source);
  const { siteSizes = {} } = settings.rememberSize === 'site' ? await chrome.storage.local.get('siteSizes') : {};
  const { url, pendingUrl } = content.tabId ? await chrome.tabs.get(content.tabId) : content;
  const size = siteSizes[hostnameOf(url || pendingUrl)]
    ?? { width: settings.defaultWidth, height: settings.defaultHeight };
  const popup = await chrome.windows.create({
    ...content,
    type: 'popup',
    incognito: sourceTab.incognito,
    ...place(workArea, size, settings.position, pointer),
  });
  // A page that moved into its own popup leaves no source page to dim.
  const dimmedTabId = content.tabId === sourceTab.id ? undefined : sourceTab.id;
  await updatePopups((popups) => ({
    ...popups,
    [popup.id]: { kind, sourceWindowId: source.id, width: popup.width, height: popup.height, dimmedTabId },
  }));
}

async function setDimming(tabId, isDimmed) {
  const { dim, dimAmount } = await loadSettings();
  // The tab can be closed by now, or show a page without content scripts.
  await chrome.tabs.sendMessage(tabId, { type: 'dim', amount: isDimmed && dim ? dimAmount : 0 }, { frameId: 0 }).catch(() => {});
}

// The window once a change of its bounds is complete, or undefined if it is closed by then. A drag
// reports every step, and on Linux the event can come before the change of state that belongs to it.
async function settledWindow(id) {
  await new Promise((resolve) => setTimeout(resolve, 300));
  return chrome.windows.get(id).catch(() => undefined);
}

// Saves the size of a popup that the user resized, by the site it shows or as the default size.
async function rememberSize({ id, type, width, height }) {
  if (type !== 'popup') return;
  const [tab] = await chrome.tabs.query({ windowId: id });
  // shortcut: a popup closed before it settles is not saved, keep the last step in its record if that matters.
  const popup = await settledWindow(id);
  if (popup?.width !== width || popup.height !== height) return;

  const { workArea } = displayOf(await chrome.system.display.getInfo(), popup);
  let resized = false;
  await updatePopups((popups) => {
    resized = id in popups && isResize(popups[id], popup, workArea);
    return resized ? { ...popups, [id]: { ...popups[id], width, height } } : popups;
  });
  if (!resized) return;

  const settings = await loadSettings();
  const hostname = hostnameOf(tab.url || tab.pendingUrl);
  if (settings.rememberSize === 'one') {
    await chrome.storage.sync.set({ defaultWidth: Math.max(width, MIN_SIZE), defaultHeight: Math.max(height, MIN_SIZE) });
  } else if (settings.rememberSize === 'site' && !popup.incognito && hostname) {
    await updateStored(chrome.storage.local, 'siteSizes', {}, (sizes) => ({ ...sizes, [hostname]: { width, height } }));
  }
}
