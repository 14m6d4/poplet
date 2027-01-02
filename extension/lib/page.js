(() => {
  const { isSearchable, isWebUrl } = typeof require === 'function' ? require('./url.js') : globalThis.Poplet.url;
  const { isBlockedSite, isOutside } = typeof require === 'function' ? require('./site.js') : globalThis.Poplet.site;
  const { readSettings } = typeof require === 'function' ? require('./settings.js') : globalThis.Poplet.settings;
  const { actionOf, hotkeyOf, startsHotkey } = typeof require === 'function' ? require('./hotkey.js') : globalThis.Poplet.hotkey;
  const { MSG, createPageMessenger } = typeof require === 'function' ? require('./protocol.js') : globalThis.Poplet.protocol;

  const MODIFIER_KEYS = { shift: 'Shift', ctrl: 'Control', alt: 'Alt' };
  // How far the pointer can move in a long press, in px. A hand is not quite still.
  const PRESS_SLOP = 5;
  // From the first press to the last release, in ms.
  const DOUBLE_TAP_TIME = 600;
  const PIN = '📌';

  // The last one is the picker of a select. :is() because Chromium before 133 throws on a bare :open.
  const OPEN = 'dialog[open], :popover-open, select:is(:open)';
  const CLOSES_ON_ESC = 'select, :modal:not([closedby="none" i]), dialog:is([closedby="any" i], [closedby="closerequest" i]), [popover]:not([popover="manual" i])';

  function hasNoModifier(event) {
    return !(event.shiftKey || event.ctrlKey || event.altKey || event.metaKey);
  }

  function distance(from, to) {
    return Math.hypot(to.screenX - from.screenX, to.screenY - from.screenY);
  }

  // Private DOM query helpers owned behind the page module's seam.
  function createPageDom({ win, doc, domApi, loc, pageOrigin }) {
    // A frame counts as its own site and as that of every page around it. about:blank and srcdoc have no
    // site of their own, and origin gives that of the page that wrote them.
    function originsHere() {
      return [loc.origin, pageOrigin, ...(loc.ancestorOrigins ?? [])];
    }

    // The slot that shows an element. assignedSlot does not tell of one in a closed shadow root.
    function slotOf(element) {
      if (element.assignedSlot || !(element.parentElement instanceof win.HTMLElement)) return element.assignedSlot;
      const slots = domApi?.openOrClosedShadowRoot(element.parentElement)?.querySelectorAll('slot') ?? [];
      return [...slots].find((slot) => slot.assignedElements().includes(element));
    }

    // Adds what is at this point inside the first element of the path, which can also be the document, and the closed
    // shadow roots around that.
    function pathInside(path, event) {
      for (;;) {
        const root = path[0] === doc ? doc : path[0] instanceof win.HTMLElement && domApi?.openOrClosedShadowRoot(path[0]);
        const element = root && root.elementFromPoint(event.clientX, event.clientY);
        if (!element || !root.contains(element)) break;
        path = [element, ...path];
      }
      const around = [];
      for (let element = path[0]; element instanceof win.Element;) {
        around.push(element);
        element = slotOf(element) ?? element.parentElement ?? element.getRootNode().host;
      }
      return [...new Set([...around, ...path])];
    }

    // The elements under the pointer, innermost first. composedPath() stops at a closed shadow root,
    // so look inside those by position.
    function pathOf(event) {
      return pathInside(event.composedPath(), event);
    }

    // This root and every shadow root under it.
    function rootsIn(root) {
      return [root, ...[...root.querySelectorAll('*')].flatMap((element) => {
        const shadow = element instanceof win.HTMLElement && domApi?.openOrClosedShadowRoot(element);
        return shadow ? rootsIn(shadow) : [];
      })];
    }

    function linkIn(path) {
      return path.find((node) => node instanceof win.Element && node.matches(':any-link'));
    }

    function linkUrl(link) {
      // An SVG link's href is an object that holds the attribute as written.
      return typeof link.href === 'string' ? link.href : URL.parse(link.href.baseVal, link.baseURI)?.href;
    }

    // The URL a trigger opens for these elements, or undefined to leave them to the browser.
    function targetUrl(path) {
      const link = linkIn(path);
      const image = path[0] instanceof win.HTMLImageElement ? path[0].currentSrc : undefined;
      const url = link ? linkUrl(link) : image;
      return isWebUrl(url) ? url : undefined;
    }

    // OPEN-7. A plain click means more than following the link when the link is a download or is being edited, or when
    // there is a control in it.
    function isOutsideLink(path, url) {
      const link = linkIn(path);
      if (!link || link.hasAttribute('download') || link.isContentEditable) return false;
      const inside = path.slice(0, path.indexOf(link));
      return !inside.some((node) => node.matches?.('button, input, select, textarea, label, summary, [role="button"]')) && isOutside(url, originsHere());
    }

    // The text selected in this frame, or '' when there is nothing to search.
    function selectedText() {
      const text = win.getSelection().toString();
      return isSearchable(text) ? text : '';
    }

    function isOnSelection(node, { clientX: x, clientY: y }) {
      if (!(node instanceof win.Element)) return false;
      // A text field does not say where its selection is.
      if (node.matches('input, textarea')) return node.matches(':focus');
      return [node.getRootNode(), doc].some((root) => {
        const selection = root.getSelection();
        return selection.rangeCount && [...selection.getRangeAt(0).getClientRects()]
          .some(({ left, right, top, bottom }) => x >= left && x <= right && y >= top && y <= bottom);
      });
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
      const target = link.getAttribute('target') || doc.querySelector('base[target]')?.target;
      if (!target) return false;
      const keyword = target.toLowerCase();
      // "_blank" never names a frame, so there is nothing to look for.
      if (keyword === '_blank') return true;
      if (['_self', '_parent', '_top'].includes(keyword) || hasFrame(win.top, target)) return false;
      // A window does not list its frames in shadow DOM.
      return !rootsIn(doc).some((root) => root.querySelector(`iframe[name="${win.CSS.escape(target)}"]`));
    }

    // The open dialogs, popovers and pickers of the page, shadow DOM included.
    function openElements() {
      return rootsIn(doc).flatMap((root) => [...root.querySelectorAll(OPEN)]);
    }

    return {
      asksForNewTab,
      isOnSelection,
      isOutsideLink,
      linkIn,
      linkUrl,
      openElements,
      originsHere,
      pathInside,
      pathOf,
      selectedText,
      targetUrl,
    };
  }

  // ACT-4: dims the source page immediately on click and follows worker confirmation.
  function createDimmer({ win, doc, messenger, getSettings }) {
    // Phases: { phase: 'clear' } | { phase: 'optimistic', cover, port } | { phase: 'confirmed', cover }.
    let state = { phase: 'clear' };

    function clear() {
      if (state.phase === 'optimistic') state.port.disconnect();
      if (state.phase !== 'clear') state.cover.remove();
      state = { phase: 'clear' };
    }

    function mountCover(amount) {
      const cover = doc.createElement('div');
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
      return cover;
    }

    // Darkens the page by this percentage; 0 makes it normal again.
    function dimPage(amount) {
      clear();
      if (!amount) return;
      state = { phase: 'confirmed', cover: mountCover(amount) };
    }

    // ACT-4: the page gets light as soon as it has the focus, because a stopped service worker needs long to say so. The cover
    // is only hidden: a tab that a popup opens can bring the focus here for a moment, and the dimming goes on after that.
    function showCover(isShown) {
      if (state.phase === 'clear') return;
      state.cover.style.setProperty('display', isShown ? 'block' : 'none', 'important');
    }

    // ACT-4: dims the source page at the click, because a stopped service worker needs up to a second to say so. What the
    // worker says later goes first. When it stops or the extension is reloaded before that, the connection breaks.
    function dimAhead() {
      const settings = getSettings();
      if (win !== win.top || !settings?.dim || !settings.dimAmount) return;
      // A page that is dark already belongs to another popup, whose dimming must not end with this connection.
      if (state.phase !== 'clear' && state.cover.isConnected) return showCover(true);
      clear();
      const cover = mountCover(settings.dimAmount);
      const port = messenger.connectUnconfirmed(() => {
        if (state.phase === 'optimistic' && state.port === port) clear();
      });
      state = { phase: 'optimistic', cover, port };
    }

    win.addEventListener('focus', ({ isTrusted }) => { if (isTrusted) showCover(false); });
    win.addEventListener('blur', ({ isTrusted }) => { if (isTrusted) showCover(true); });
    // The browser can keep a page it leaves and show it again as it was, long after the popup closed.
    win.addEventListener('pagehide', () => dimPage(0));

    return { dimAhead, dimPage };
  }

  // ACT-2: manages the 📌 title prefix for a pinned popup, instantiated lazily when a top frame enters popup mode.
  function createPinTitle(doc, MutationObserverCtor, perf, clock) {
    // The browser's PDF viewer titles the window itself and leaves document.title empty, so the service worker says
    // what that title is.
    const isPdf = doc.contentType === 'application/pdf';
    // Holds the mark while the page has no title of its own.
    const standIn = doc.createElement('title');
    // Phases: { phase: 'unpinned', pdfTitle } | { phase: 'pinned', ownTitle, pdfTitle, markedAt, markTimer }.
    let pin = { phase: 'unpinned', pdfTitle: '' };

    // document.title has no spaces at its ends.
    const withMark = (title) => (title.startsWith(PIN) ? title : `${PIN} ${title}`.trim());

    function readOwnTitle() {
      if (pin.phase !== 'pinned') return;
      const title = isPdf ? pin.pdfTitle : doc.title;
      if (title === pin.ownTitle || title === withMark(pin.ownTitle)) return;
      // The page can build on a title it read with our mark in it, or put that back later.
      // shortcut: a pin the page itself puts in a new title is lost on unpin, keep the marked titles if that matters.
      pin.ownTitle = title.replaceAll(/📌 ?/gu, '').trim();
    }

    function markTitle() {
      if (pin.phase !== 'pinned') return;
      readOwnTitle();
      if (doc.title === withMark(pin.ownTitle)) return;
      // The title of the page can still come.
      if (!pin.ownTitle && doc.readyState === 'loading') return;
      // At the end, because the first title of a document counts and the page can still add one.
      if (doc.head && !doc.querySelector('title:not(svg *)')) doc.documentElement.append(standIn);
      doc.title = withMark(pin.ownTitle);
      pin.markedAt = perf.now();
    }

    // Marks a new title at once, except when the last mark is that recent: a page that puts its own title back
    // after every change would otherwise never get any further. Ignore unrelated DOM mutations so body updates
    // never schedule or starve a pending title mark.
    const titleObserver = new MutationObserverCtor(() => {
      if (pin.phase !== 'pinned' || doc.title === withMark(pin.ownTitle)) return;
      if (perf.now() - pin.markedAt > 100) {
        clock.clearTimeout(pin.markTimer);
        pin.markTimer = undefined;
        markTitle();
      } else if (pin.markTimer === undefined) {
        pin.markTimer = clock.setTimeout(() => {
          if (pin.phase !== 'pinned') return;
          pin.markTimer = undefined;
          markTitle();
        }, 100);
      }
    });

    function showPin(isPinned) {
      if (isPinned === (pin.phase === 'pinned')) return;
      if (isPinned) {
        pin = {
          phase: 'pinned',
          ownTitle: isPdf ? pin.pdfTitle : doc.title,
          pdfTitle: pin.pdfTitle,
          markedAt: -Infinity,
          markTimer: undefined,
        };
        markTitle();
        doc.addEventListener('DOMContentLoaded', markTitle);
        titleObserver.observe(doc, { childList: true, characterData: true, subtree: true });
      } else {
        titleObserver.disconnect();
        doc.removeEventListener('DOMContentLoaded', markTitle);
        clock.clearTimeout(pin.markTimer);
        readOwnTitle();
        const { ownTitle, pdfTitle } = pin;
        pin = { phase: 'unpinned', pdfTitle };
        if (doc.title !== ownTitle) doc.title = ownTitle;
        if (!ownTitle || doc.querySelector('title:not(svg *)') !== standIn) standIn.remove();
      }
    }

    function readPdfTitle(title) {
      // Our own mark is reported too.
      if (!isPdf || title.startsWith(PIN)) return;
      pin.pdfTitle = title;
      if (pin.phase !== 'pinned') return;
      // The viewer replaced the mark in the window but not in the document, where setting the same title again does nothing.
      // Not textContent: that empties the title first, the window shows the address for it, and we would answer that forever.
      standIn.text = PIN;
      markTitle();
    }

    return { readPdfTitle, showPin };
  }

  function createPage({
    win = window,
    doc = document,
    runtime,
    storage,
    domApi = globalThis.chrome?.dom,
    loc = globalThis.location,
    pageOrigin = globalThis.origin,
    canDim = true,
    perf = win.performance ?? globalThis.performance,
    clock = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id) },
    dom: injectedDom,
    initialSettings,
  }) {
    const messenger = createPageMessenger(runtime);
    const dom = injectedDom ?? createPageDom({ win, doc, domApi, loc, pageOrigin });
    const AbortCtor = win.AbortController ?? AbortController;
    const bubblingPhase = win.Event?.BUBBLING_PHASE ?? 3;

    // Single owner for all page runtime state (exposed read-only via getState()).
    const state = { settings: initialSettings, inPopup: false, isPinnedTab: false };
    const getSettings = () => state.settings;
    const isBlockedHere = () => isBlockedSite(state.settings.blockedSites, dom.originsHere());

    const dimmer = canDim ? createDimmer({ win, doc, messenger, getSettings }) : undefined;
    const dimAhead = () => dimmer?.dimAhead();

    // Lazily instantiated only when a top frame enters popup mode (never allocated on normal tabs).
    let pinController;
    function ensurePinTitle() {
      if (!pinController && win === win.top) {
        pinController = createPinTitle(doc, win.MutationObserver, perf, clock);
      }
      return pinController;
    }

    function askIfInPopup() {
      messenger.askInPopup();
    }

    async function loadSettings() {
      if (!storage) return state.settings;
      const before = state.settings;
      state.settings = readSettings(await storage.sync.get());
      // Ahead, because a click cannot wait for the answer.
      if (state.settings.pinnedTabLinks && !before?.pinnedTabLinks) askIfInPopup();
      return state.settings;
    }

    // Whether this trigger may act on the event.
    function mayTrigger(name, event) {
      // runtime.id is gone in pages that outlive an update of the extension: leave the event alone there.
      return Boolean(state.settings?.[name] && event.isTrusted && messenger.isAlive() && !isBlockedHere());
    }

    // True when the configured modifier is down and no other one is.
    function isModifierHeld(event) {
      return ['shift', 'ctrl', 'alt', 'meta'].every((key) => event[`${key}Key`] === (key === state.settings.modifier));
    }

    // Opens a popup for a URL, or searches the text.
    function openTarget({ url, text }, { screenX: x, screenY: y }) {
      if (url) messenger.open(url, { x, y });
      else messenger.search(text, { x, y });
    }

    // =========================================================================
    // Capture-phase click order is load-bearing and kept explicit in this file:
    //   1. Long press click swallow
    //   2. Modifier+click & pinned-tab outside-link click
    //   3. Links-in-popup target="_top" rewrite
    // =========================================================================

    // --- 1. Long press ---
    // Phases: { phase: 'idle' } | { phase: 'pressing', event, path, timer } | { phase: 'fired' }.
    let longPress = { phase: 'idle' };

    function cancelPress() {
      if (longPress.phase !== 'pressing') return;
      clock.clearTimeout(longPress.timer);
      longPress = { phase: 'idle' };
    }

    win.addEventListener('pointerdown', (event) => {
      cancelPress();
      if (longPress.phase === 'fired') longPress = { phase: 'idle' };
      if (event.button !== 0 || event.pointerType !== 'mouse' || !hasNoModifier(event) || !mayTrigger('longPress', event)) return;
      const path = dom.pathOf(event);
      const url = dom.targetUrl(path);
      if (!url) return;
      const timer = clock.setTimeout(() => {
        if (longPress.phase !== 'pressing') return;
        longPress = { phase: 'fired' };
        openTarget({ url }, event);
      }, state.settings.longPressMs);
      longPress = { phase: 'pressing', event, path, timer };
    }, true);

    win.addEventListener('pointermove', (event) => {
      // A second button is a move too.
      if (longPress.phase === 'pressing' && (event.buttons !== 1 || distance(longPress.event, event) > PRESS_SLOP)) cancelPress();
    }, true);

    for (const type of ['pointerup', 'pointercancel', 'dragstart', 'contextmenu', 'wheel', 'keydown']) {
      win.addEventListener(type, cancelPress, { capture: true, passive: true });
    }
    // Other parts of a page can scroll by themselves, such as a live chat.
    win.addEventListener('scroll', (event) => {
      if (longPress.phase === 'pressing' && longPress.path.includes(event.target)) cancelPress();
    }, { capture: true, passive: true });

    win.addEventListener('click', (event) => {
      // The release can be lost, for example over another window. A click made with the keyboard has detail 0.
      if (longPress.phase !== 'fired' || !event.isTrusted || !event.detail) return;
      longPress = { phase: 'idle' };
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);

    // --- Drag & drop ---
    // Esc ends a drag in the same way as a drop on nothing: with dragend and the dropEffect 'none'. So Poplet takes the
    // drops that nothing on the page takes, because only a real drop gives a drop event.
    // The browser shows a drag to no frame of another origin than the one it began in.
    // Phases: { phase: 'idle' } | { phase: 'dragging', target, takesDrop, dragoverEnd }.
    let drag = { phase: 'idle' };

    function setDrag(target, { relay = false } = {}) {
      if (drag.phase === 'dragging') drag.dragoverEnd?.abort();
      drag = target ? { phase: 'dragging', target, takesDrop: false, dragoverEnd: null } : { phase: 'idle' };
      if (relay) messenger.dragged(target);
    }

    // The browser drags HTML links by itself, but not SVG ones.
    win.addEventListener('pointerdown', (event) => {
      if (!mayTrigger('drag', event)) return;
      const path = dom.pathOf(event);
      const link = dom.linkIn(path);
      if (!(link instanceof win.SVGElement) || !dom.targetUrl(path)) return;
      const style = link.getAttribute('style');
      link.style.webkitUserDrag = 'element';
      link.style.userSelect = 'none';
      const restore = () => {
        link.setAttribute('style', style ?? '');
        // Without the line above this would leave an empty one.
        if (style === null) link.removeAttribute('style');
      };
      // The browser cancels the pointer as soon as the drag has begun.
      const released = new AbortCtor();
      for (const type of ['pointerup', 'pointercancel']) {
        win.addEventListener(type, () => { released.abort(); restore(); }, { capture: true, signal: released.signal });
      }
    }, true);

    win.addEventListener('dragstart', (event) => {
      if (longPress.phase === 'fired') {
        // The button is still down after a long press.
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (!mayTrigger('drag', event)) return;
      const { types } = event.dataTransfer;
      // The browser gives a selection as text without an address, also when it is dragged by a link in it.
      const isSelection = types.includes('text/plain') && !types.includes('text/uri-list');
      const target = isSelection ? { text: dom.selectedText() } : { url: dom.targetUrl(dom.pathOf(event)) };
      if (!target.url && !target.text) return;
      // An SVG link comes without data.
      if (target.url && !types.length) event.dataTransfer.setData('text/uri-list', target.url);
      setDrag({ ...target, screenX: event.screenX, screenY: event.screenY }, { relay: true });
    }, true);

    function takeDrop(event) {
      // Only the last listener that the event reaches knows whether the page accepted the drop. cancelBubble is true once
      // the event was stopped.
      const isLast = event.cancelBubble || (event.currentTarget === win && event.eventPhase === bubblingPhase);
      if (!isLast) return;
      if (drag.phase !== 'dragging' || !mayTrigger('drag', event)) return;
      if (event.defaultPrevented && event.dataTransfer.dropEffect !== 'none') return;
      // The browser itself drops into text fields.
      if (dom.pathOf(event)[0].matches?.(':read-write')) return;
      event.preventDefault();
      // Where the site allows neither, as for a list that is sorted by dragging, there is no drop.
      event.dataTransfer.dropEffect = event.dataTransfer.effectAllowed.startsWith('link') ? 'link' : 'copy';
      drag.takesDrop = true;
    }

    // The browser gives up a drop when the last event before it was not accepted, and on each element it comes to it sends
    // a dragenter first. So take the drop from the first event on, or a quick drag is lost.
    // shortcut: a quick drop on a target that accepts only in dragover opens a popup, because nothing tells of that target yet.
    for (const type of ['dragenter', 'dragover']) {
      win.addEventListener(type, (event) => {
        if (drag.phase !== 'dragging') return;
        drag.takesDrop = false;
        drag.dragoverEnd?.abort();
        drag.dragoverEnd = new AbortCtor();
        // On every element, because the page can stop the event at any of them without accepting the drop. Added again each
        // time, to come after the listeners the page has there.
        for (const node of dom.pathOf(event)) {
          for (const capture of [true, false]) node.addEventListener(type, takeDrop, { capture, signal: drag.dragoverEnd.signal });
        }
      }, true);
    }

    win.addEventListener('drop', (event) => {
      if (drag.phase !== 'dragging' || !drag.takesDrop || !event.isTrusted) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const { target } = drag;
      setDrag(undefined, { relay: true });
      if (distance(target, event) >= state.settings.dragDistance) openTarget(target, event);
    }, true);

    win.addEventListener('dragend', () => {
      if (drag.phase === 'dragging') setDrag(undefined, { relay: true });
    }, true);
    // There is no dragend when the page takes the dragged element away, and no pointermove during a drag.
    win.addEventListener('pointermove', () => {
      if (drag.phase === 'dragging') setDrag(undefined, { relay: true });
    }, true);

    // --- Double-tap ---
    // The keys go to the frame that has the focus, and the mouse to the frame that has the pointer. So the first tells
    // all frames of the tab about a double-tap, and the second knows what is under the pointer and whether a click or the
    // wheel came in between.
    // Phases: { phase: 'idle' } | { phase: 'first-down', startedAt } | { phase: 'awaiting-second', startedAt }
    //   | { phase: 'second-down', firstStartedAt, startedAt }.
    let hover;
    let mouseUsedAt = 0;
    let doubleTap = { phase: 'idle' };
    // Frames have their own clocks, which start when they load.
    const timeOf = (event) => perf.timeOrigin + event.timeStamp;

    for (const type of ['pointermove', 'pointerover']) {
      win.addEventListener(type, (event) => { hover = event; }, true);
    }
    win.addEventListener('pointerout', (event) => { if (!event.relatedTarget) hover = undefined; }, true);
    for (const type of ['pointerdown', 'wheel']) {
      win.addEventListener(type, (event) => { mouseUsedAt = timeOf(event); }, { capture: true, passive: true });
    }
    win.addEventListener('blur', () => { doubleTap = { phase: 'idle' }; });

    win.addEventListener('keydown', (event) => {
      if (event.repeat) return;
      const isTap = mayTrigger('doubleTap', event) && !event.isComposing
        && event.key === MODIFIER_KEYS[state.settings.modifier] && isModifierHeld(event);
      if (!isTap) {
        doubleTap = { phase: 'idle' };
        return;
      }
      const startedAt = timeOf(event);
      doubleTap = doubleTap.phase === 'awaiting-second' && startedAt - doubleTap.startedAt <= DOUBLE_TAP_TIME
        ? { phase: 'second-down', firstStartedAt: doubleTap.startedAt, startedAt }
        : { phase: 'first-down', startedAt };
    }, true);

    win.addEventListener('keyup', (event) => {
      const settings = state.settings;
      const isRelease = settings && event.key === MODIFIER_KEYS[settings.modifier] && hasNoModifier(event);
      if (!isRelease || (doubleTap.phase !== 'first-down' && doubleTap.phase !== 'second-down')) {
        doubleTap = { phase: 'idle' };
        return;
      }
      // Windows would move the focus to the menu of the browser, and the second tap with it.
      if (event.key === 'Alt') event.preventDefault();
      if (doubleTap.phase === 'first-down') {
        doubleTap = { phase: 'awaiting-second', startedAt: doubleTap.startedAt };
        return;
      }
      if (timeOf(event) - doubleTap.firstStartedAt <= DOUBLE_TAP_TIME) {
        const since = doubleTap.firstStartedAt;
        doubleTap = { phase: 'idle' };
        messenger.doubleTap(since);
      } else {
        doubleTap = { phase: 'awaiting-second', startedAt: doubleTap.startedAt };
      }
    }, true);

    // --- 2. Modifier+click & pinned-tab outside-link click ---
    function clickedUrl(event) {
      const isModifierClick = mayTrigger('modifierClick', event) && isModifierHeld(event);
      const isPinnedTabClick = state.isPinnedTab && mayTrigger('pinnedTabLinks', event) && hasNoModifier(event);
      if (!isModifierClick && !isPinnedTabClick) return undefined;
      const path = dom.pathOf(event);
      const url = dom.targetUrl(path);
      return url && (isModifierClick || dom.isOutsideLink(path, url)) ? url : undefined;
    }

    // On window in the capture phase from document start, so this runs before any handler of the site.
    win.addEventListener('click', (event) => {
      const url = clickedUrl(event);
      if (!url) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      // A click made with the keyboard has detail 0 and claims to be at 0, 0.
      const pointer = event.detail ? { x: event.screenX, y: event.screenY } : undefined;
      messenger.open(url, pointer);
      dimAhead();
    }, true);

    // --- 3. Links inside a popup (OPEN-4) ---
    // A plain click on a link that asks for a new tab navigates the popup instead. Changing the
    // target for the length of the click leaves the page its own handlers and the browser the rest.
    win.addEventListener('click', (event) => {
      if (!state.inPopup || !event.isTrusted || !hasNoModifier(event)) return;
      const link = dom.linkIn(dom.pathOf(event));
      if (!link) return;
      // Phases: { phase: 'watching', triesLeft } | { phase: 'overridden', restore, triesLeft } | { phase: 'aborted' }.
      let hijack = { phase: 'watching', triesLeft: 10 };
      const keepInPopup = () => {
        if (hijack.phase === 'aborted') return;
        if (link.hasAttribute('download') || !isWebUrl(dom.linkUrl(link)) || !dom.asksForNewTab(link)) return;
        // Without a URL this navigates nothing, and it gives null when the sandbox of the iframe forbids
        // navigating the top page. The link then keeps its target, and the sandbox decides about a new tab.
        if (win !== win.top && !win.open('', '_top')) return;
        // A page that sets its own target back each time would keep this going forever. It gets its new tab,
        // which becomes a link popup.
        if (!hijack.triesLeft) {
          hijack = { phase: 'aborted' };
          observer.disconnect();
          return;
        }
        hijack = { phase: 'overridden', restore: link.getAttribute('target'), triesLeft: hijack.triesLeft - 1 };
        link.setAttribute('target', '_top');
      };
      // The page can still set a target in its own handlers. An observer runs between those and the navigation.
      const observer = new win.MutationObserver(keepInPopup);
      keepInPopup();
      if (hijack.phase !== 'aborted') observer.observe(link, { attributeFilter: ['target'] });
      clock.setTimeout(() => {
        observer.disconnect();
        if (hijack.phase !== 'overridden' || link.getAttribute('target') !== '_top') return;
        if (hijack.restore === null) link.removeAttribute('target');
        else link.setAttribute('target', hijack.restore);
      });
    }, true);

    // --- Service worker wake-up ---
    // The browser stops the service worker after 30 idle seconds, and a start takes longer than all the rest of opening a
    // popup. So the first key or press of what can become a trigger or hotkey starts it.
    win.addEventListener('keydown', (event) => {
      const settings = state.settings;
      if (!settings || event.repeat || !event.isTrusted || !messenger.isAlive()) return;
      // Typing a capital letter is not the start of a trigger.
      if (event.composedPath()[0].matches?.(':read-write')) return;
      const isModifier = event.key === MODIFIER_KEYS[settings.modifier] && isModifierHeld(event);
      if ((isModifier && (mayTrigger('modifierClick', event) || mayTrigger('doubleTap', event))) || startsHotkey(settings, event.key)) {
        messenger.wake();
      }
    }, true);

    // The key can have gone to a text field, or to another window.
    win.addEventListener('pointerdown', (event) => {
      if (clickedUrl(event)) messenger.wake();
    }, true);

    // An empty message while the user acts in a popup keeps the worker awake for Esc and hotkeys.
    // Not on scroll, which a page can do by itself.
    let wokenAt = -Infinity;
    for (const type of ['pointermove', 'wheel', 'keydown']) {
      win.addEventListener(type, ({ isTrusted, timeStamp }) => {
        if (!state.inPopup || !isTrusted || !messenger.isAlive() || timeStamp - wokenAt < 5000) return;
        wokenAt = timeStamp;
        messenger.wake();
      }, { capture: true, passive: true });
    }

    // --- Context menu pointer (POS-1) ---
    let menuPointer;
    win.addEventListener('contextmenu', (event) => {
      menuPointer = event.button < 0 ? undefined : { x: event.screenX, y: event.screenY };
      // Picking an item takes longer than a start of the worker. Blocked sites too: the menu works there (SITE-1).
      if (state.settings?.contextMenu && event.isTrusted && messenger.isAlive()) messenger.menuOpened(menuPointer);
    }, true);

    // --- Hotkeys (KEY-1) ---
    // The hotkey is ours, so the page sees neither the press nor the release of its key.
    for (const type of ['keydown', 'keyup']) {
      win.addEventListener(type, (event) => {
        const settings = state.settings;
        if (!settings || !event.isTrusted || event.isComposing || !messenger.isAlive()) return;
        const action = actionOf(settings, hotkeyOf(event));
        if (!action) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (type === 'keydown' && !event.repeat) {
          messenger.hotkey(action, action === MSG.HOTKEY_SEARCH ? dom.selectedText() : undefined);
        }
      }, true);
    }

    // --- Close popup on Esc (CLOSE-2) ---
    // What was open before the page got each Escape key, keyed by event so overlapping presses never clobber each other.
    const openBeforeEsc = new WeakMap();
    win.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !event.isTrusted || !state.inPopup) return;
      openBeforeEsc.set(event, dom.openElements());
      // Added again for each key, to come after the listeners the page has on window.
      win.removeEventListener('keydown', closeOnEsc);
      win.addEventListener('keydown', closeOnEsc);
    }, true);

    // Not in the capture phase: a key the page stops before window never gets here.
    function closeOnEsc(event) {
      // True when a listener on window stopped the key.
      if (event.cancelBubble) return;
      if (event.key !== 'Escape' || !state.inPopup || !state.settings?.closeOnEsc || !event.isTrusted || !hasNoModifier(event)) return;
      // A repeat comes from the press that already closed a dialog or left fullscreen.
      if (event.repeat || event.isComposing || doc.fullscreenElement) return;
      // The browser closes these itself, after this event.
      if (dom.openElements().some((element) => element.matches(CLOSES_ON_ESC))) return;
      const before = openBeforeEsc.get(event) ?? [];
      // The page can still handle the key in a listener it adds during the event.
      clock.setTimeout(() => {
        const closedByPage = before.some((element) => !element.isConnected || !element.matches(OPEN));
        if (!event.defaultPrevented && !closedByPage) messenger.closePopup();
      });
    }

    // --- Popup display-mode detection & bfcache ---
    // Chromium shows a page as standalone in a popup that an extension opened, but not in a normal window
    // or a site's own popup, so nearly every page can tell without waking the service worker.
    const popupDisplay = win.matchMedia?.('(display-mode: standalone), (display-mode: fullscreen)');
    popupDisplay?.addEventListener('change', () => { if (popupDisplay.matches) askIfInPopup(); });
    // A page that comes back from the back/forward cache missed what was said in the meantime.
    win.addEventListener('pageshow', (event) => { if (event.persisted) askIfInPopup(); });
    if (popupDisplay?.matches) askIfInPopup();

    // --- Messages from background ---
    messenger.onMessage((message, sender, sendResponse) => {
      if (message.type === MSG.DIM) {
        dimmer?.dimPage(message.amount);
        return;
      }
      if (message.type === MSG.TITLE) {
        if (message.title) ensurePinTitle()?.readPdfTitle(message.title);
        return;
      }
      if (message.type === MSG.IN_POPUP) {
        state.inPopup = Boolean(message.inPopup);
        state.isPinnedTab = Boolean(message.isPinnedTab);
        if (message.title && (state.inPopup || message.pinned)) ensurePinTitle()?.readPdfTitle(message.title);
        if (message.pinned || pinController) ensurePinTitle()?.showPin(Boolean(message.pinned));
        return;
      }
      if (message.type === MSG.DRAGGED) {
        setDrag(message.target);
        return;
      }
      if (message.type === MSG.DOUBLE_TAP) {
        if (!hover || mouseUsedAt > message.since || !mayTrigger('doubleTap', hover)) return;
        // By position, because the page can have scrolled since the pointer moved.
        const path = dom.pathInside([doc], hover);
        // The pointer is in that iframe, which knows better what is under it.
        if (path[0].contentWindow) return;
        const url = dom.targetUrl(path);
        const text = !url && dom.isOnSelection(path[0], hover) && dom.selectedText();
        if (url || text) openTarget({ url, text }, hover);
        return;
      }
      if (message.type === MSG.MENU_POINTER_QUERY) {
        sendResponse(menuPointer);
        return;
      }
      if (message.type === MSG.SELECTION_QUERY) {
        // The toolbar icon asks every frame of the tab at once, and the first answer counts. Frames keep their
        // selections, so the one the user is in answers before any other.
        const text = dom.selectedText();
        if (!text) return undefined;
        if (doc.hasFocus() && !doc.activeElement?.matches('iframe, frame')) return sendResponse(text);
        clock.setTimeout(() => sendResponse(text), 100);
        return true;
      }
    });

    if (storage) {
      loadSettings();
      // Not storage.onChanged: that sends each write of siteSizes, old map and new, to every frame of every tab.
      storage.sync.onChanged.addListener(() => loadSettings());
    }

    return {
      getState: () => ({ settings: state.settings, inPopup: state.inPopup, isPinnedTab: state.isPinnedTab }),
      loadSettings,
    };
  }

  const api = { createPage };
  (globalThis.Poplet ??= {}).page = api;
  if (typeof module === 'object') module.exports = api;
})();
