let cover;

// Darkens the page by this percentage; 0 makes it normal again.
function dimPage(amount) {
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

chrome.runtime.onMessage.addListener((message) => {
  if (message.type === 'dim') dimPage(message.amount);
});

// The browser can keep a page it leaves and show it again as it was, long after the popup closed.
window.addEventListener('pagehide', () => dimPage(0));
