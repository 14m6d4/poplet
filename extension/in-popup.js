// Whether this page is in one of Poplet's popups. The service worker decides and says so when the page
// asks, when the popup gets on record and when the tab moves to another window.
let inPopup = false;
// Whether this page is in a tab that is pinned in the browser. Only known when the option of OPEN-7 asks for it.
let isPinnedTab = false;

// Chromium shows a page as standalone in a popup that an extension opened, but not in a normal window
// or a site's own popup, so nearly every page can tell without waking the service worker.
const popupDisplay = matchMedia('(display-mode: standalone), (display-mode: fullscreen)');

function askIfInPopup() {
  if (chrome.runtime?.id) chrome.runtime.sendMessage({ type: 'inPopup?' });
}

chrome.runtime.onMessage.addListener((message) => {
  if (message.type === 'inPopup') ({ inPopup, isPinnedTab } = message);
});
popupDisplay.addEventListener('change', () => { if (popupDisplay.matches) askIfInPopup(); });
// A page that comes back from the back/forward cache missed what was said in the meantime.
window.addEventListener('pageshow', (event) => { if (event.persisted) askIfInPopup(); });
if (popupDisplay.matches) askIfInPopup();

// This root and every shadow root under it.
function rootsIn(root) {
  return [root, ...[...root.querySelectorAll('*')].flatMap((element) => {
    const shadow = element instanceof HTMLElement && chrome.dom.openOrClosedShadowRoot(element);
    return shadow ? rootsIn(shadow) : [];
  })];
}

// Whether a frame under this window has the name. This also finds the frames of other origins.
function hasFrame(parent, name) {
  const frames = Array.from({ length: parent.length }, (_, index) => parent[index]);
  let named;
  try { named = parent[name]; } catch { /* another origin, without a frame of that name */ }
  return frames.includes(named) || frames.some((frame) => hasFrame(frame, name));
}

// The browser opens a new tab for "_blank" and for any name it does not find.
function asksForNewTab(link) {
  const target = link.getAttribute('target') || document.querySelector('base[target]')?.target;
  if (!target) return false;
  const keyword = target.toLowerCase();
  // "_blank" never names a frame, so there is nothing to look for.
  if (keyword === '_blank') return true;
  if (['_self', '_parent', '_top'].includes(keyword) || hasFrame(top, target)) return false;
  // A window does not list its frames in shadow DOM.
  return !rootsIn(document).some((root) => root.querySelector(`iframe[name="${CSS.escape(target)}"]`));
}

// OPEN-4: a plain click on a link that asks for a new tab navigates the popup instead. Changing the
// target for the length of the click leaves the page its own handlers and the browser the rest.
window.addEventListener('click', (event) => {
  if (!inPopup || !event.isTrusted || !hasNoModifier(event)) return;
  const link = linkIn(pathOf(event));
  if (!link) return;
  let target;
  let triesLeft = 10;
  const keepInPopup = () => {
    if (link.hasAttribute('download') || !isWebUrl(linkUrl(link)) || !asksForNewTab(link)) return;
    // Without a URL this navigates nothing, and it gives null when the sandbox of the iframe forbids
    // navigating the top page. The link then keeps its target, and the sandbox decides about a new tab.
    if (window !== top && !window.open('', '_top')) return;
    // A page that sets its own target back each time would keep this going forever. It gets its new tab,
    // which becomes a link popup.
    if (!triesLeft--) return observer.disconnect();
    target = link.getAttribute('target');
    link.setAttribute('target', '_top');
  };
  keepInPopup();
  // The page can still set a target in its own handlers. An observer runs between those and the navigation.
  const observer = new MutationObserver(keepInPopup);
  observer.observe(link, { attributeFilter: ['target'] });
  setTimeout(() => {
    observer.disconnect();
    if (target === undefined || link.getAttribute('target') !== '_top') return;
    if (target === null) link.removeAttribute('target');
    else link.setAttribute('target', target);
  });
}, true);

// The last one is the picker of a select. :is() because Chromium before 133 throws on a bare :open.
const OPEN = 'dialog[open], :popover-open, select:is(:open)';
const CLOSES_ON_ESC = 'select, :modal:not([closedby="none" i]), dialog:is([closedby="any" i], [closedby="closerequest" i]), [popover]:not([popover="manual" i])';

// The open dialogs, popovers and pickers of the page, shadow DOM included.
function openElements() {
  return rootsIn(document).flatMap((root) => [...root.querySelectorAll(OPEN)]);
}

// The browser stops the service worker after 30 idle seconds, and Esc and the hotkeys then wait for it to start. An empty
// message while the user does something in the popup keeps it running. Not on scroll, which a page can do by itself.
let wokenAt = -Infinity;
for (const type of ['pointermove', 'wheel', 'keydown']) {
  window.addEventListener(type, ({ isTrusted, timeStamp }) => {
    if (!inPopup || !isTrusted || !chrome.runtime?.id || timeStamp - wokenAt < 5000) return;
    wokenAt = timeStamp;
    // Rejects when an update of the extension comes in between.
    chrome.runtime.sendMessage({ type: 'wake' }).catch(() => {});
  }, { capture: true, passive: true });
}

// What was open before the page got the key, to see afterwards whether the page closed any of it.
let openBeforeEsc = [];
window.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || !event.isTrusted || !inPopup) return;
  openBeforeEsc = openElements();
  // Added again for each key, to come after the listeners the page has on window.
  window.removeEventListener('keydown', closeOnEsc);
  window.addEventListener('keydown', closeOnEsc);
}, true);

// CLOSE-2. Not in the capture phase: a key the page stops before window never gets here.
function closeOnEsc(event) {
  // True when a listener on window stopped the key.
  if (event.cancelBubble) return;
  if (event.key !== 'Escape' || !inPopup || !settings?.closeOnEsc || !event.isTrusted || !hasNoModifier(event)) return;
  // A repeat comes from the press that already closed a dialog or left fullscreen.
  if (event.repeat || event.isComposing || document.fullscreenElement) return;
  // The browser closes these itself, after this event.
  if (openElements().some((element) => element.matches(CLOSES_ON_ESC))) return;
  // The page can still handle the key in a listener it adds during the event.
  setTimeout(() => {
    const closedByPage = openBeforeEsc.some((element) => !element.isConnected || !element.matches(OPEN));
    if (!event.defaultPrevented && !closedByPage) chrome.runtime?.sendMessage({ type: 'closePopup' });
  });
}
