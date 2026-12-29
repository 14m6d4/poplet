(() => {
  const { MSG } = typeof require === 'function' ? require('./protocol.js') : globalThis.Poplet.protocol;

  function createDimmer({ win = window, doc = document, messenger, getSettings }) {
    let cover;
    // The connection to the service worker while it has not yet said whether the page stays dimmed.
    let unconfirmed;

    // Darkens the page by this percentage; 0 makes it normal again.
    function dimPage(amount) {
      unconfirmed?.disconnect();
      cover?.remove();
      if (!amount) return;
      cover = doc.createElement('div');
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
      doc.documentElement.append(cover);
      cover.showPopover();
    }

    // ACT-4: the page gets light as soon as it has the focus, because a stopped service worker needs long to say so. The cover
    // is only hidden: a tab that a popup opens can bring the focus here for a moment, and the dimming goes on after that.
    function showCover(isShown) {
      cover?.style.setProperty('display', isShown ? 'block' : 'none', 'important');
    }

    // ACT-4: dims the source page at the click, because a stopped service worker needs up to a second to say so. What the
    // worker says later goes first. When it stops or the extension is reloaded before that, the connection breaks.
    function dimAhead() {
      const settings = getSettings();
      if (win !== win.top || !settings?.dim) return;
      // A page that is dark already belongs to another popup, whose dimming must not end with this connection.
      if (cover?.isConnected) return showCover(true);
      dimPage(settings.dimAmount);
      unconfirmed = messenger.connectUnconfirmed(() => dimPage(0));
    }

    win.addEventListener('focus', ({ isTrusted }) => { if (isTrusted) showCover(false); });
    win.addEventListener('blur', ({ isTrusted }) => { if (isTrusted) showCover(true); });
    // The browser can keep a page it leaves and show it again as it was, long after the popup closed.
    win.addEventListener('pagehide', () => dimPage(0));
    messenger.onMessage((message) => {
      if (message.type === MSG.DIM) dimPage(message.amount);
    });

    return { dimAhead, dimPage };
  }

  const api = { createDimmer };
  (globalThis.Poplet ??= {}).dim = api;
  if (typeof module === 'object') module.exports = api;
})();
