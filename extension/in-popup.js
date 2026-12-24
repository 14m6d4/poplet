// Whether this page is in one of Poplet's popups. The service worker decides and says so when the page
// asks, when the popup gets on record and when the tab moves to another window.
let inPopup = false;

// Chromium shows a page as standalone in a popup that an extension opened, but not in a normal window
// or a site's own popup, so nearly every page can tell without waking the service worker.
const popupDisplay = matchMedia('(display-mode: standalone), (display-mode: fullscreen)');

function askIfInPopup() {
  if (chrome.runtime?.id) chrome.runtime.sendMessage({ type: 'inPopup?' });
}

chrome.runtime.onMessage.addListener((message) => {
  if (message.type === 'inPopup') inPopup = message.inPopup;
});
popupDisplay.addEventListener('change', () => { if (popupDisplay.matches) askIfInPopup(); });
// A page that comes back from the back/forward cache missed what was said in the meantime.
window.addEventListener('pageshow', (event) => { if (event.persisted) askIfInPopup(); });
if (popupDisplay.matches) askIfInPopup();

// OPEN-4: a plain click on a link that asks for a new tab navigates the popup instead. Changing the
// target for the length of the click leaves the page its own handlers and the browser the rest.
window.addEventListener('click', (event) => {
  if (!inPopup || !event.isTrusted || !hasNoModifier(event)) return;
  const link = linkIn(pathOf(event));
  if (!link || link.hasAttribute('download') || !isWebUrl(linkUrl(link))) return;
  const target = link.getAttribute('target');
  if ((target ?? document.querySelector('base[target]')?.target)?.toLowerCase() !== '_blank') return;
  // Without a URL this navigates nothing, and it gives null when the sandbox of the iframe forbids
  // navigating the top page. The link then keeps its target, and the sandbox decides about a new tab.
  if (window !== top && !window.open('', '_top')) return;
  link.setAttribute('target', '_top');
  setTimeout(() => {
    if (target === null) link.removeAttribute('target');
    else link.setAttribute('target', target);
  });
}, true);

// The last one is the picker of a select. :is() because Chromium before 133 throws on a bare :open.
const OPEN = 'dialog[open], :popover-open, select:is(:open)';
const CLOSES_ON_ESC = 'select, :modal:not([closedby="none" i]), dialog:is([closedby="any" i], [closedby="closerequest" i]), [popover]:not([popover="manual" i])';

// The open dialogs, popovers and pickers under this root, shadow DOM included.
function openIn(root) {
  return [...root.querySelectorAll(OPEN), ...[...root.querySelectorAll('*')].flatMap((element) => {
    const shadow = element instanceof HTMLElement && chrome.dom.openOrClosedShadowRoot(element);
    return shadow ? openIn(shadow) : [];
  })];
}

// What was open before the page got the key, to see afterwards whether the page closed any of it.
let openBeforeEsc = [];
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && event.isTrusted && inPopup) openBeforeEsc = openIn(document);
}, true);

// CLOSE-2. Not in the capture phase: a key the page stops never gets here.
window.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || !inPopup || !settings?.closeOnEsc || !event.isTrusted || !hasNoModifier(event)) return;
  // A repeat comes from the press that already closed a dialog or left fullscreen.
  if (event.repeat || event.isComposing || document.fullscreenElement) return;
  // The browser closes these itself, after this event.
  if (openIn(document).some((element) => element.matches(CLOSES_ON_ESC))) return;
  // Later listeners of the page can still handle the key.
  setTimeout(() => {
    const closedByPage = openBeforeEsc.some((element) => !element.isConnected || !element.matches(OPEN));
    if (!event.defaultPrevented && !closedByPage) chrome.runtime?.sendMessage({ type: 'closePopup' });
  });
});
