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
  link.setAttribute('target', '_top');
  setTimeout(() => {
    if (target === null) link.removeAttribute('target');
    else link.setAttribute('target', target);
    // A sandboxed iframe may open tabs but not navigate the top page, so the service worker does that.
    if (window !== top && !event.defaultPrevented) chrome.runtime?.sendMessage({ type: 'navigate', url: linkUrl(link) });
  });
}, true);
