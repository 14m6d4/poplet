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

// Whether a dialog or popover that Esc closes is open under this root, shadow DOM included.
function closesOnEsc(root) {
  return root.querySelector(':modal, dialog[open]:is([closedby="any" i], [closedby="closerequest" i]), :popover-open:not([popover="manual" i])')
    || [...root.querySelectorAll('*')].some((element) => {
      const shadow = element instanceof HTMLElement && chrome.dom.openOrClosedShadowRoot(element);
      return shadow && closesOnEsc(shadow);
    });
}

// CLOSE-2. Not in the capture phase: a key the page stops never gets here.
window.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || !inPopup || !settings?.closeOnEsc || !event.isTrusted || !hasNoModifier(event)) return;
  // A repeat comes from the press that already closed a dialog or left fullscreen.
  if (event.repeat || event.isComposing || document.fullscreenElement) return;
  // The browser closes these itself, after this event.
  if (closesOnEsc(document)) return;
  // Later listeners of the page can still handle the key.
  setTimeout(() => {
    if (!event.defaultPrevented) chrome.runtime?.sendMessage({ type: 'closePopup' });
  });
});
