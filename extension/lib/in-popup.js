(() => {
  const { isWebUrl } = typeof require === 'function' ? require('./url.js') : globalThis.Poplet.url;
  const { CLOSES_ON_ESC, OPEN } = typeof require === 'function' ? require('./page-dom.js') : globalThis.Poplet.pageDom;
  const { MSG } = typeof require === 'function' ? require('./protocol.js') : globalThis.Poplet.protocol;

  const PIN = '📌';

  function hasNoModifier(event) {
    return !(event.shiftKey || event.ctrlKey || event.altKey || event.metaKey);
  }

  function createInPopup({ win = window, doc = document, dom, messenger, getSettings, state }) {
    // Chromium shows a page as standalone in a popup that an extension opened, but not in a normal window
    // or a site's own popup, so nearly every page can tell without waking the service worker.
    const popupDisplay = win.matchMedia('(display-mode: standalone), (display-mode: fullscreen)');

    function askIfInPopup() {
      messenger.askInPopup();
    }

    // ACT-2: the window shows the title of the top frame. Scoped here so pin logic leaks no globals.
    const pinController = win === win.top ? createPinTitle(doc, win.MutationObserver, win.performance) : undefined;

    messenger.onMessage((message) => {
      if (message.title) pinController?.readPdfTitle(message.title);
      if (message.type === MSG.IN_POPUP) {
        state.inPopup = Boolean(message.inPopup);
        state.isPinnedTab = Boolean(message.isPinnedTab);
        pinController?.showPin(Boolean(message.pinned));
      }
    });
    popupDisplay.addEventListener('change', () => { if (popupDisplay.matches) askIfInPopup(); });
    // A page that comes back from the back/forward cache missed what was said in the meantime.
    win.addEventListener('pageshow', (event) => { if (event.persisted) askIfInPopup(); });
    if (popupDisplay.matches) askIfInPopup();

    // OPEN-4: a plain click on a link that asks for a new tab navigates the popup instead. Changing the
    // target for the length of the click leaves the page its own handlers and the browser the rest.
    win.addEventListener('click', (event) => {
      if (!state.inPopup || !event.isTrusted || !hasNoModifier(event)) return;
      const link = dom.linkIn(dom.pathOf(event));
      if (!link) return;
      let target;
      let triesLeft = 10;
      const keepInPopup = () => {
        if (link.hasAttribute('download') || !isWebUrl(dom.linkUrl(link)) || !dom.asksForNewTab(link)) return;
        // Without a URL this navigates nothing, and it gives null when the sandbox of the iframe forbids
        // navigating the top page. The link then keeps its target, and the sandbox decides about a new tab.
        if (win !== win.top && !win.open('', '_top')) return;
        // A page that sets its own target back each time would keep this going forever. It gets its new tab,
        // which becomes a link popup.
        if (!triesLeft--) return observer.disconnect();
        target = link.getAttribute('target');
        link.setAttribute('target', '_top');
      };
      keepInPopup();
      // The page can still set a target in its own handlers. An observer runs between those and the navigation.
      const observer = new win.MutationObserver(keepInPopup);
      observer.observe(link, { attributeFilter: ['target'] });
      setTimeout(() => {
        observer.disconnect();
        if (target === undefined || link.getAttribute('target') !== '_top') return;
        if (target === null) link.removeAttribute('target');
        else link.setAttribute('target', target);
      });
    }, true);

    // The browser stops the service worker after 30 idle seconds, and Esc and the hotkeys then wait for it to start. An empty
    // message while the user does something in the popup keeps it running. Not on scroll, which a page can do by itself.
    let wokenAt = -Infinity;
    for (const type of ['pointermove', 'wheel', 'keydown']) {
      win.addEventListener(type, ({ isTrusted, timeStamp }) => {
        if (!state.inPopup || !isTrusted || !messenger.isAlive() || timeStamp - wokenAt < 5000) return;
        wokenAt = timeStamp;
        messenger.wake();
      }, { capture: true, passive: true });
    }

    // What was open before the page got the key, to see afterwards whether the page closed any of it.
    let openBeforeEsc = [];
    win.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !event.isTrusted || !state.inPopup) return;
      openBeforeEsc = dom.openElements();
      // Added again for each key, to come after the listeners the page has on window.
      win.removeEventListener('keydown', closeOnEsc);
      win.addEventListener('keydown', closeOnEsc);
    }, true);

    // CLOSE-2. Not in the capture phase: a key the page stops before window never gets here.
    function closeOnEsc(event) {
      // True when a listener on window stopped the key.
      if (event.cancelBubble) return;
      if (event.key !== 'Escape' || !state.inPopup || !getSettings()?.closeOnEsc || !event.isTrusted || !hasNoModifier(event)) return;
      // A repeat comes from the press that already closed a dialog or left fullscreen.
      if (event.repeat || event.isComposing || doc.fullscreenElement) return;
      // The browser closes these itself, after this event.
      if (dom.openElements().some((element) => element.matches(CLOSES_ON_ESC))) return;
      // The page can still handle the key in a listener it adds during the event.
      setTimeout(() => {
        const closedByPage = openBeforeEsc.some((element) => !element.isConnected || !element.matches(OPEN));
        if (!event.defaultPrevented && !closedByPage) messenger.closePopup();
      });
    }

    return { askIfInPopup };
  }

  function createPinTitle(doc, MutationObserverCtor, perf) {
    let pinned = false;
    // The title the page gave itself.
    let ownTitle = '';
    // The browser's PDF viewer titles the window itself and leaves document.title empty, so the service worker says
    // what that title is.
    const isPdf = doc.contentType === 'application/pdf';
    let pdfTitle = '';
    // Holds the mark while the page has no title of its own.
    const standIn = doc.createElement('title');
    let markedAt = -Infinity;
    let markTimer;

    // document.title has no spaces at its ends.
    const withMark = (title) => (title.startsWith(PIN) ? title : `${PIN} ${title}`.trim());

    function readOwnTitle() {
      const title = isPdf ? pdfTitle : doc.title;
      if (title === ownTitle || title === withMark(ownTitle)) return;
      // The page can build on a title it read with our mark in it, or put that back later.
      // shortcut: a pin the page itself puts in a new title is lost on unpin, keep the marked titles if that matters.
      ownTitle = title.replaceAll(/📌 ?/gu, '').trim();
    }

    function markTitle() {
      readOwnTitle();
      if (doc.title === withMark(ownTitle)) return;
      // The title of the page can still come.
      if (!ownTitle && doc.readyState === 'loading') return;
      // At the end, because the first title of a document counts and the page can still add one.
      if (doc.head && !doc.querySelector('title:not(svg *)')) doc.documentElement.append(standIn);
      doc.title = withMark(ownTitle);
      markedAt = perf.now();
    }

    // Marks a new title at once, except when the last mark is that recent: a page that puts its own title back
    // after every change would otherwise never get any further.
    const titleObserver = new MutationObserverCtor(() => {
      clearTimeout(markTimer);
      if (perf.now() - markedAt > 100) markTitle();
      else markTimer = setTimeout(markTitle, 100);
    });

    function showPin(isPinned) {
      if (isPinned === pinned) return;
      pinned = isPinned;
      if (pinned) {
        ownTitle = isPdf ? pdfTitle : doc.title;
        markTitle();
        doc.addEventListener('DOMContentLoaded', markTitle);
        titleObserver.observe(doc, { childList: true, characterData: true, subtree: true });
      } else {
        titleObserver.disconnect();
        doc.removeEventListener('DOMContentLoaded', markTitle);
        clearTimeout(markTimer);
        readOwnTitle();
        if (doc.title !== ownTitle) doc.title = ownTitle;
        if (!ownTitle || doc.querySelector('title:not(svg *)') !== standIn) standIn.remove();
      }
    }

    function readPdfTitle(title) {
      // Our own mark is reported too.
      if (!isPdf || title.startsWith(PIN)) return;
      pdfTitle = title;
      if (!pinned) return;
      // The viewer replaced the mark in the window but not in the document, where setting the same title again does nothing.
      // Not textContent: that empties the title first, the window shows the address for it, and we would answer that forever.
      standIn.text = PIN;
      markTitle();
    }

    return { readPdfTitle, showPin };
  }

  const api = { createInPopup };
  (globalThis.Poplet ??= {}).inPopup = api;
  if (typeof module === 'object') module.exports = api;
})();
