importScripts('lib/url.js', 'lib/settings.js', 'lib/state.js', 'lib/placement.js');

const DEFAULT_SIZE = { width: 900, height: 900 };

// The browser stops this worker when it is idle: register every listener here at the top level,
// and keep state in chrome.storage, never in a global.
chrome.runtime.onMessage.addListener((message, sender) => {
  if (message.type === 'open' && isWebUrl(message.url)) openPopup({ url: message.url }, 'link', sender.tab);
  if (message.type === 'inPopup?') tellIfInPopup(sender.tab.id, { documentId: sender.documentId });
  if (message.type === 'closePopup') closePopup(sender.tab.windowId);
});

// The tab of a popup goes before its window does.
chrome.tabs.onRemoved.addListener((tabId, { windowId }) => forgetPopup(windowId));
chrome.windows.onRemoved.addListener(forgetPopup);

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

// OPEN-4: a tab opened from a popup. In the background or in a new window it stays where it is, in front of a
// window that was there it becomes a popup.
// `active` comes from the event, because a next tab can be in front by now. The opener comes from the open
// tabs, because Edge leaves it out of the event.
async function onTabCreated(createdAt, { id, windowId, active, incognito }, popupsBefore, openTabs) {
  const tab = openTabs.find((openTab) => openTab.id === id);
  const hasTab = (popupId) => openTabs.some((openTab) => openTab.windowId === Number(popupId));
  // A tab forgets its opener when that one closes. Then it was the popup that was on record when the tab came,
  // has no tab now, and was not being closed by Poplet: that is the user going back. A tab that is gone itself
  // can be from any popup.
  const [openerId] = (tab?.openerTabId
    ? Object.entries({ ...popupsBefore, ...await getPopups() }).find(([, { tabId }]) => tabId === tab.openerTabId)
    : Object.entries(popupsBefore).find(([popupId, { closing }]) => !closing && !(tab && hasTab(popupId)))) ?? [];
  if (!openerId) return;
  if ((await chrome.windows.get(windowId)).type !== 'normal') return;
  await updateStored(chrome.storage.session, 'popupTabCreatedAt', 0, () => createdAt);
  if (!tab || !active) return;
  // Shift+click and "Open link in new window" give the tab a window of its own, a script only when there
  // is no normal window to put the tab in.
  const tabs = await chrome.tabs.query({ windowId });
  const normalWindows = await chrome.windows.getAll({ windowTypes: ['normal'] });
  if (tabs.length === 1 && normalWindows.some((other) => other.id !== windowId && other.incognito === incognito)) return;
  // Left alone, the browser would pick a neighbour of the tab that leaves, not the tab the user was on.
  const { activeTabIds } = await chrome.storage.session.get({ activeTabIds: [] });
  const previous = tabs.find((tab) => activeTabIds.includes(tab.id));
  if (previous) await chrome.tabs.update(previous.id, { active: true });
  await openPopup({ tabId: id }, 'link', { windowId: Number(openerId), incognito });
}

async function closePopup(windowId) {
  if (!(windowId in await getPopups())) return;
  await updatePopups(({ [windowId]: popup, ...others }) => (popup ? { ...others, [windowId]: { ...popup, closing: true } } : others));
  await chrome.windows.remove(windowId);
}

async function autoClose(popups) {
  const settings = readSettings(await chrome.storage.sync.get());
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

// Open popups by window id: { kind: 'link', sourceWindowId, tabId }, with closing: true once Poplet closes it.
// A popup that is not in here is foreign.
function updatePopups(change) {
  return updateStored(chrome.storage.session, 'popups', {}, change);
}

function forgetPopup(windowId) {
  return updatePopups(({ [windowId]: closed, ...others }) => others);
}

// Opens a popup that shows { url }, or takes over the live tab { tabId }.
async function openPopup(content, kind, sourceTab) {
  const [source, displays] = await Promise.all([
    // The source can be a popup that has closed itself.
    chrome.windows.get(sourceTab.windowId).catch(() => chrome.windows.getLastFocused()),
    chrome.system.display.getInfo(),
  ]);
  const popup = await chrome.windows.create({
    ...content,
    type: 'popup',
    incognito: sourceTab.incognito,
    ...centreIn(displayOf(displays, source).workArea, DEFAULT_SIZE),
  });
  await updatePopups((popups) => ({ ...popups, [popup.id]: { kind, sourceWindowId: source.id, tabId: popup.tabs[0].id } }));
  await tellIfInPopup(popup.tabs[0].id);
}
