let cover;
// Ends a dimming that the service worker has not confirmed.
let unconfirmed;

// Darkens the page by this percentage; 0 makes it normal again.
function dimPage(amount) {
  clearTimeout(unconfirmed);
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
// worker says later goes first. It says nothing when the extension is reloaded in between, and the page must not stay dark.
function dimAhead() {
  if (window !== top || !settings.dim) return;
  dimPage(settings.dimAmount);
  unconfirmed = setTimeout(() => dimPage(0), 5000);
}

chrome.runtime.onMessage.addListener((message) => {
  if (message.type === 'dim') dimPage(message.amount);
});

// The browser can keep a page it leaves and show it again as it was, long after the popup closed.
window.addEventListener('pagehide', () => dimPage(0));
