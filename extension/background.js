importScripts('lib/url.js', 'lib/settings.js', 'lib/state.js', 'lib/placement.js');

// The browser stops this worker when it is idle: register every listener here at the top level,
// and keep state in chrome.storage, never in a global.
chrome.runtime.onMessage.addListener((message, sender) => {
  if (message.type === 'open' && isWebUrl(message.url)) openPopup({ url: message.url }, 'link', sender.tab, message.pointer);
  if (message.type === 'hotkeyToggle') toggle(sender.tab);
  if (message.type === 'hotkeySearch') search(message.text, sender.tab);
  if (message.type === 'inPopup?') tellIfInPopup(sender.tab.id, { documentId: sender.documentId });
  if (message.type === 'closePopup') closePopup(sender.tab.windowId);
});

// The tab of a popup goes before its window does.
chrome.tabs.onRemoved.addListener((tabId, { windowId }) => forgetPopup(windowId));
chrome.windows.onRemoved.addListener((windowId) => {
  forgetPopup(windowId);
  updateFocusOrder((ids) => ids.filter((id) => id !== windowId));
});

chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId !== chrome.windows.WINDOW_ID_NONE) onFocus(windowId, Date.now());
});

chrome.tabs.onCreated.addListener((tab) => {
  const createdAt = Date.now();
  // Not in the queue: a popup that closes itself right after opening the tab is soon off the record.
  // Under the lock of the record, so that a popup whose tab went before this one came is already off it.
  const popupsNow = navigator.locks.request('popups', getPopups);
  const lookups = Promise.all([popupsNow, chrome.tabs.query({})]);
  inOrder(async () => onTabCreated(createdAt, tab, ...await lookups));
});

chrome.tabs.onAttached.addListener((tabId) => tellIfInPopup(tabId));

// Tells the frames of a tab whether they are in one of Poplet's popups.
async function tellIfInPopup(tabId, frames = {}) {
  const { windowId } = await chrome.tabs.get(tabId);
  const inPopup = windowId in await getPopups();
  // Without a page that listens, there is nobody to tell: a page that is still loading asks by itself.
  await chrome.tabs.sendMessage(tabId, { type: 'inPopup', inPopup }, frames).catch(() => {});
}

// A tab that a popup opens in a normal window gives that window the focus, sometimes before its opener
// has been looked up. One lock for both events makes the focus wait for the tab.
function inOrder(task) {
  return navigator.locks.request('tabs and focus', task);
}

async function onFocus(windowId, focusedAt) {
  // First of all, so that a popup which is still opening is not among them.
  const popups = await getPopups();
  await inOrder(async () => {
    if ((await chrome.windows.get(windowId)).type !== 'normal') {
      const tabs = await chrome.tabs.query({ active: true, windowType: 'normal' });
      return updateStored(chrome.storage.session, 'activeTabIds', [], () => tabs.map((tab) => tab.id));
    }
    const { popupTabCreatedAt } = await chrome.storage.session.get({ popupTabCreatedAt: 0 });
    await updateStored(chrome.storage.session, 'popupTabCreatedAt', 0, () => 0);
    if (focusedAt - popupTabCreatedAt > 1000) await autoClose(popups);
  });
}

// OPEN-4: a tab opened from a popup. One in the background, or that the user opened in a new window, stays where
// it is. Any other becomes a popup.
// `active` and `index` come from the event, because a next tab can be there by now. The opener comes from the open
// tabs, because Edge leaves it out of the event.
async function onTabCreated(createdAt, { id, windowId, index, active, status, incognito }, popupsBefore, openTabs) {
  const tab = openTabs.find((openTab) => openTab.id === id);
  const hasTab = (popupId) => openTabs.some((openTab) => openTab.windowId === Number(popupId));
  // A tab forgets its opener when that one closes. Then it was the popup that was on record when the tab came,
  // has no tab now, and was not being closed by Poplet: that is the user going back. A tab that is gone itself
  // can be from any popup.
  const [openerId, opener] = (tab?.openerTabId
    ? Object.entries({ ...popupsBefore, ...await getPopups() }).find(([, { tabId }]) => tabId === tab.openerTabId)
    : Object.entries(popupsBefore).find(([popupId, { closing }]) => !closing && !(tab && hasTab(popupId)))) ?? [];
  if (!openerId) return;
  if ((await chrome.windows.get(windowId)).type !== 'normal') return;
  await updateStored(chrome.storage.session, 'popupTabCreatedAt', 0, () => createdAt);
  if (!tab || !active) return;
  // The first tab of a new window. One that the user opens is already loading when it is created, one that a
  // script opens is still empty.
  if (index === 0 && status === 'loading') return;
  // Left alone, the browser would pick a neighbour of the tab that leaves, not the tab the user was on.
  const { activeTabIds } = await chrome.storage.session.get({ activeTabIds: [] });
  const tabs = await chrome.tabs.query({ windowId });
  const previous = tabs.find((tab) => activeTabIds.includes(tab.id));
  if (previous) await chrome.tabs.update(previous.id, { active: true });
  await openPopup({ tabId: id }, 'link', { id: opener.tabId, windowId: Number(openerId), incognito });
}

async function closePopup(windowId) {
  if (!(windowId in await getPopups())) return;
  await updatePopups(({ [windowId]: popup, ...others }) => (popup ? { ...others, [windowId]: { ...popup, closing: true } } : others));
  await chrome.windows.remove(windowId);
}

async function autoClose(popups) {
  const settings = await loadSettings();
  if (!settings.autoClose) return;
  for (const { id, state, tabs } of await chrome.windows.getAll({ populate: true })) {
    if (popups[id]?.kind !== 'link' || state === 'minimized') continue;
    if (settings.keepAudible && tabs.some((tab) => tab.audible)) continue;
    closePopup(id);
  }
}

async function getPopups() {
  return (await chrome.storage.session.get({ popups: {} })).popups;
}

chrome.windows.onBoundsChanged.addListener(async ({ id }) => {
  if ((await settledWindow(id))?.state !== 'maximized' || !(await loadSettings()).promoteOnMaximize) return;
  const [tab] = await chrome.tabs.query({ windowId: id });
  if (tab) promote(tab);
});

chrome.contextMenus.onClicked.addListener(async ({ menuItemId, linkUrl, srcUrl, selectionText, frameId = 0 }, clickedTab) => {
  // A click inside a PDF viewer can come without a real tab. It was in the tab in front.
  const hasTab = clickedTab?.id >= 0;
  const tab = hasTab ? clickedTab : (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
  if (menuItemId === 'openPage') return openPage(tab);
  if (menuItemId === 'promote') return promote(tab);
  // A page without content scripts has no pointer position to give, and the page around a PDF viewer an old one.
  const pointer = hasTab
    ? await chrome.tabs.sendMessage(tab.id, { type: 'menuPointer?' }, { frameId }).catch(() => undefined)
    : undefined;
  // OPEN-2: an image inside a link opens the link.
  const url = linkUrl ?? srcUrl;
  if (menuItemId === 'openTarget' && isWebUrl(url)) openPopup({ url }, 'link', tab, pointer);
  if (menuItemId.startsWith('engine-')) search(selectionText, tab, Number(menuItemId.slice('engine-'.length)), pointer);
});

chrome.action.onClicked.addListener(async (tab) => {
  const { toolbarIcon, engines } = await loadSettings();
  if (toolbarIcon === 'options') return chrome.runtime.openOptionsPage();
  if (toolbarIcon === 'page') return openPage(tab);
  // A page without content scripts gives an error, a page with nothing selected no answer.
  const text = await chrome.tabs.sendMessage(tab.id, { type: 'selection?' }).catch(() => undefined);
  let problem = '';
  if (!engines.length) problem = 'No engine to search with. Add one on the options page.';
  else if (!text) problem = 'No selected text to search. Poplet cannot read browser pages or extension stores.';
  // A click that does nothing says why on the icon of its tab, until a click that works or another page.
  await chrome.action.setBadgeText({ tabId: tab.id, text: problem ? '!' : '' });
  await chrome.action.setTitle({ tabId: tab.id, title: problem });
  if (!problem) await search(text, tab);
});

// The browser keeps the context menu, with the items that are in it, while the worker is stopped and
// after a restart. It has no event before the menu opens, so the items follow the focused window.
chrome.runtime.onInstalled.addListener(() => buildMenu());
chrome.runtime.onStartup.addListener(() => buildMenu());
chrome.storage.sync.onChanged.addListener(({ contextMenu, engines }) => {
  if (contextMenu || engines) buildMenu();
});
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

// Makes the items that the options ask for. In one queue with their updates, so that no item is made
// twice and the last build wins.
function buildMenu() {
  return navigator.locks.request('menu', async () => {
    const { contextMenu, engines } = await loadSettings();
    await chrome.contextMenus.removeAll();
    if (!contextMenu) return;
    chrome.contextMenus.create({
      id: 'openTarget',
      title: 'Open in popup',
      contexts: ['link', 'image'],
      targetUrlPatterns: ['http://*/*', 'https://*/*'],
    });
    // ENG-1: one engine is one item, several are a submenu.
    const parentId = engines.length > 1 ? 'search' : undefined;
    if (parentId) chrome.contextMenus.create({ id: parentId, title: 'Search in popup', contexts: ['selection'] });
    engines.forEach(({ name }, index) => chrome.contextMenus.create({
      id: `engine-${index}`, parentId, title: parentId ? name : `Search with ${name}`, contexts: ['selection'],
    }));
    await showForWindow();
  });
}

// Offers what fits the focused window. Runs one at a time, so that the last change of focus wins.
function updateMenu(windowId) {
  return navigator.locks.request('menu', () => showForWindow(windowId));
}

async function showForWindow(windowId) {
  if (!(await loadSettings()).contextMenu) return;
  const { id, type } = await (windowId ? chrome.windows.get(windowId) : chrome.windows.getLastFocused());
  const popups = await getPopups();
  await offer({ id: 'openPage', title: 'Open page in popup', contexts: ['page'] }, type === 'normal');
  await offer({
    id: 'promote',
    title: 'Move popup to a tab',
    contexts: ['page', 'selection', 'link', 'editable', 'image', 'video', 'audio'],
  }, id in popups);
}

// ENG-1: an item that does not fit is taken out, not hidden. The browser counts hidden items too when it
// decides to put the items of an extension in a submenu.
async function offer(item, fits) {
  if (fits) chrome.contextMenus.create(item, () => chrome.runtime.lastError); // fails when it is already there
  else await chrome.contextMenus.remove(item.id).catch(() => {}); // rejects when it is not there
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
  for (const { dimmedTabId } of Object.values(await getPopups())) if (dimmedTabId) setDimming(dimmedTabId, true);
});

chrome.windows.onBoundsChanged.addListener(rememberSize);

// Open popups by window id: { kind: 'link' or 'page', sourceWindowId, tabId, width, height, dimmedTabId },
// with closing: true once Poplet closes it. The size is the one Poplet or the user gave it last, without
// maximizing or snapping. dimmedTabId is the tab of the source page until the source window gets focus.
// A popup that is not in here is foreign.
function updatePopups(change) {
  return updateStored(chrome.storage.session, 'popups', {}, change);
}

function forgetPopup(windowId) {
  return updatePopups(({ [windowId]: closed, ...others }) => others);
}

// Window ids, the last focused first. Windows not focused since the extension started are missing.
function updateFocusOrder(change) {
  return updateStored(chrome.storage.session, 'focusOrder', [], change);
}

async function toggle(tab) {
  if (!await promote(tab)) await openPage(tab);
}

// OPEN-2: opens a search for the text with the engine at this place in the list, if there is both.
async function search(text, sourceTab, index = 0, pointer) {
  const engine = (await loadSettings()).engines[index];
  if (engine && isSearchable(text)) await openPopup({ url: engineUrl(engine.url, text) }, 'link', sourceTab, pointer);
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
    // The source can be a popup that has closed itself.
    chrome.windows.get(sourceTab.windowId).catch(() => chrome.windows.getLastFocused()),
    chrome.system.display.getInfo(),
    loadSettings(),
  ]);
  const { workArea } = displayOf(displays, pointer ? { left: pointer.x, top: pointer.y, width: 0, height: 0 } : source);
  const { siteSizes = {} } = settings.rememberSize === 'site' ? await chrome.storage.local.get('siteSizes') : {};
  const size = siteSizes[hostnameOf(content.url ?? await addressOf(content.tabId))]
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
    [popup.id]: {
      kind, sourceWindowId: source.id, tabId: popup.tabs[0].id, width: popup.width, height: popup.height, dimmedTabId,
    },
  }));
  await tellIfInPopup(popup.tabs[0].id);
}

// A tab that a page has just opened by script has no address for its first milliseconds, and never gets
// one when the script gave none.
async function addressOf(tabId) {
  for (let tries = 0; tries < 10; tries++) {
    const { url, pendingUrl } = await chrome.tabs.get(tabId);
    if (url || pendingUrl) return url || pendingUrl;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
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
