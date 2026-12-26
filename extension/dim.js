let cover;
// The connection to the service worker while it has not yet said whether the page stays dimmed.
let unconfirmed;

// Darkens the page by this percentage; 0 makes it normal again.
function dimPage(amount) {
  unconfirmed?.disconnect();
  cover?.remove();
  if (!amount) return;
  cover = document.createElement('div');
  cover.popover = 'manual'; // The top layer: above everything on the page, an open dialog included.
  const style = {
    all: 'initial',
    display: 'block',
    position: 'fixed',
    inset: '0',
    background: `rgb(0 0 0 / ${amount}%)`,
    'pointer-events': 'none',
  };
  for (const [name, value] of Object.entries(style)) cover.style.setProperty(name, value, 'important');
  document.documentElement.append(cover);
  cover.showPopover();
}

// ACT-4: dims the source page at the click, because a stopped service worker needs up to a second to say so. What the
// worker says later goes first. When it stops or the extension is reloaded before that, the connection breaks.
function dimAhead() {
  if (window !== top || !settings.dim) return;
  // A page that is dark already belongs to another popup, whose dimming must not end with this connection.
  if (cover?.isConnected) return showCover(true);
  dimPage(settings.dimAmount);
  unconfirmed = chrome.runtime.connect();
  unconfirmed.onDisconnect.addListener(() => dimPage(0));
}

// ACT-4: the page gets light as soon as it has the focus, because a stopped service worker needs long to say so. The cover
// is only hidden: a tab that a popup opens can bring the focus here for a moment, and the dimming goes on after that.
function showCover(isShown) {
  cover?.style.setProperty('display', isShown ? 'block' : 'none', 'important');
}
window.addEventListener('focus', ({ isTrusted }) => { if (isTrusted) showCover(false); });
window.addEventListener('blur', ({ isTrusted }) => { if (isTrusted) showCover(true); });

chrome.runtime.onMessage.addListener((message) => {
  if (message.type === 'dim') dimPage(message.amount);
});

// The browser can keep a page it leaves and show it again as it was, long after the popup closed.
window.addEventListener('pagehide', () => dimPage(0));
