let settings;

async function loadSettings() {
  const before = settings;
  settings = readSettings(await chrome.storage.sync.get());
  // Ahead, because a click cannot wait for the answer.
  if (settings.pinnedTabLinks && !before?.pinnedTabLinks) askIfInPopup();
}

loadSettings();
// Not storage.onChanged: that sends each write of siteSizes, old map and new, to every frame of every tab.
chrome.storage.sync.onChanged.addListener(() => loadSettings());

// Whether this trigger may act on the event.
function mayTrigger(name, event) {
  // runtime.id is gone in pages that outlive an update of the extension: leave the event alone there.
  return Boolean(settings?.[name] && event.isTrusted && chrome.runtime?.id && !isBlockedHere());
}

// A frame counts as its own site and as that of every page around it. about:blank and srcdoc have no
// site of their own, and origin gives that of the page that wrote them.
function originsHere() {
  return [location.origin, origin, ...location.ancestorOrigins];
}

function isBlockedHere() {
  return isBlockedSite(settings.blockedSites, originsHere());
}

// The URL that this click opens in a popup, or undefined to leave it to the page.
function clickedUrl(event) {
  const isModifierClick = mayTrigger('modifierClick', event) && isModifierHeld(event);
  const isPinnedTabClick = isPinnedTab && mayTrigger('pinnedTabLinks', event) && hasNoModifier(event);
  if (!isModifierClick && !isPinnedTabClick) return undefined;
  const path = pathOf(event);
  const url = targetUrl(path);
  return url && (isModifierClick || isOutsideLink(path, url)) ? url : undefined;
}

// OPEN-7. A plain click means more than following the link when the link is a download or is being edited, or when
// there is a control in it.
function isOutsideLink(path, url) {
  const link = linkIn(path);
  if (!link || link.hasAttribute('download') || link.isContentEditable) return false;
  const inside = path.slice(0, path.indexOf(link));
  return !inside.some((node) => node.matches?.('button, input, select, textarea, label, summary, [role="button"]')) && isOutside(url, originsHere());
}

// On window in the capture phase from document start, so this runs before any handler of the site.
window.addEventListener('click', (event) => {
  const url = clickedUrl(event);
  if (!url) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  // A click made with the keyboard has detail 0 and claims to be at 0, 0.
  const pointer = event.detail ? { x: event.screenX, y: event.screenY } : undefined;
  chrome.runtime.sendMessage({ type: 'open', url, pointer });
  dimAhead();
}, true);

// The browser stops the service worker after 30 idle seconds, and a start takes longer than all the rest of opening a
// popup. So the first key or press of what can become a trigger or hotkey starts it. The worker does nothing for it, but
// keep the place of a context menu.
function wakeWorker(news) {
  // Rejects when an update of the extension comes in between.
  chrome.runtime.sendMessage({ type: 'wake', ...news }).catch(() => {});
}

window.addEventListener('keydown', (event) => {
  if (!settings || event.repeat || !event.isTrusted || !chrome.runtime?.id) return;
  // Typing a capital letter is not the start of a trigger.
  if (event.composedPath()[0].matches?.(':read-write')) return;
  const isModifier = event.key === MODIFIER_KEYS[settings.modifier] && isModifierHeld(event);
  if ((isModifier && (mayTrigger('modifierClick', event) || mayTrigger('doubleTap', event))) || startsHotkey(settings, event.key)) wakeWorker();
}, true);

// The key can have gone to a text field, or to another window.
window.addEventListener('pointerdown', (event) => {
  if (clickedUrl(event)) wakeWorker();
}, true);

function hasNoModifier(event) {
  return !(event.shiftKey || event.ctrlKey || event.altKey || event.metaKey);
}

// True when the configured modifier is down and no other one is.
function isModifierHeld(event) {
  return ['shift', 'ctrl', 'alt', 'meta'].every((key) => event[`${key}Key`] === (key === settings.modifier));
}

// The elements under the pointer, innermost first. composedPath() stops at a closed shadow root,
// so look inside those by position.
function pathOf(event) {
  return pathInside(event.composedPath(), event);
}

// Adds what is at this point inside the first element of the path, which can also be the document, and the closed
// shadow roots around that.
function pathInside(path, event) {
  for (;;) {
    const root = path[0] === document ? document : path[0] instanceof HTMLElement && chrome.dom.openOrClosedShadowRoot(path[0]);
    const element = root && root.elementFromPoint(event.clientX, event.clientY);
    if (!element || !root.contains(element)) break;
    path = [element, ...path];
  }
  const around = [];
  for (let element = path[0]; element instanceof Element;) {
    around.push(element);
    element = slotOf(element) ?? element.parentElement ?? element.getRootNode().host;
  }
  return [...new Set([...around, ...path])];
}

// The slot that shows an element. assignedSlot does not tell of one in a closed shadow root.
function slotOf(element) {
  if (element.assignedSlot || !(element.parentElement instanceof HTMLElement)) return element.assignedSlot;
  const slots = chrome.dom.openOrClosedShadowRoot(element.parentElement)?.querySelectorAll('slot') ?? [];
  return [...slots].find((slot) => slot.assignedElements().includes(element));
}

// The URL a trigger opens for these elements, or undefined to leave them to the browser.
function targetUrl(path) {
  const link = linkIn(path);
  const image = path[0] instanceof HTMLImageElement ? path[0].currentSrc : undefined;
  const url = link ? linkUrl(link) : image;
  return isWebUrl(url) ? url : undefined;
}

function linkIn(path) {
  return path.find((node) => node instanceof Element && node.matches(':any-link'));
}

function linkUrl(link) {
  // An SVG link's href is an object that holds the attribute as written.
  return typeof link.href === 'string' ? link.href : URL.parse(link.href.baseVal, link.baseURI)?.href;
}
