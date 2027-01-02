(() => {
  const { isBlockedSite } = typeof require === 'function' ? require('./site.js') : globalThis.Poplet.site;
  const { actionOf, hotkeyOf, startsHotkey } = typeof require === 'function' ? require('./hotkey.js') : globalThis.Poplet.hotkey;
  const { MSG } = typeof require === 'function' ? require('./protocol.js') : globalThis.Poplet.protocol;

  const MODIFIER_KEYS = { shift: 'Shift', ctrl: 'Control', alt: 'Alt' };
  // How far the pointer can move in a long press, in px. A hand is not quite still.
  const PRESS_SLOP = 5;
  // From the first press to the last release, in ms.
  const DOUBLE_TAP_TIME = 600;

  function hasNoModifier(event) {
    return !(event.shiftKey || event.ctrlKey || event.altKey || event.metaKey);
  }

  function distance(from, to) {
    return Math.hypot(to.screenX - from.screenX, to.screenY - from.screenY);
  }

  function createTriggers({
    win = window,
    doc = document,
    dom,
    messenger,
    getSettings,
    getState,
    dimAhead = () => {},
    perf = performance,
    clock = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id) },
  }) {
    const isBlockedHere = () => isBlockedSite(getSettings().blockedSites, dom.originsHere());

    // Whether this trigger may act on the event.
    function mayTrigger(name, event) {
      // runtime.id is gone in pages that outlive an update of the extension: leave the event alone there.
      return Boolean(getSettings()?.[name] && event.isTrusted && messenger.isAlive() && !isBlockedHere());
    }

    // True when the configured modifier is down and no other one is.
    function isModifierHeld(event) {
      const settings = getSettings();
      return ['shift', 'ctrl', 'alt', 'meta'].every((key) => event[`${key}Key`] === (key === settings.modifier));
    }

    // Opens a popup for a URL, or searches the text.
    function openTarget({ url, text }, { screenX: x, screenY: y }) {
      if (url) messenger.open(url, { x, y });
      else messenger.search(text, { x, y });
    }

    // --- Long press (registered before modifier+click so the click ending a long press is swallowed first) ---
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
      }, getSettings().longPressMs);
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
      const released = new AbortController();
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
      const isLast = event.cancelBubble || (event.currentTarget === win && event.eventPhase === Event.BUBBLING_PHASE);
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
        drag.dragoverEnd = new AbortController();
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
      if (distance(target, event) >= getSettings().dragDistance) openTarget(target, event);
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
        && event.key === MODIFIER_KEYS[getSettings().modifier] && isModifierHeld(event);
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
      const settings = getSettings();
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

    // --- Modifier+click & pinned-tab outside-link click ---
    function clickedUrl(event) {
      const isModifierClick = mayTrigger('modifierClick', event) && isModifierHeld(event);
      const isPinnedTabClick = getState().isPinnedTab && mayTrigger('pinnedTabLinks', event) && hasNoModifier(event);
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

    // The browser stops the service worker after 30 idle seconds, and a start takes longer than all the rest of opening a
    // popup. So the first key or press of what can become a trigger or hotkey starts it.
    win.addEventListener('keydown', (event) => {
      const settings = getSettings();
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

    // --- Context menu pointer (POS-1) ---
    let menuPointer;
    win.addEventListener('contextmenu', (event) => {
      menuPointer = event.button < 0 ? undefined : { x: event.screenX, y: event.screenY };
      // Picking an item takes longer than a start of the worker. Blocked sites too: the menu works there (SITE-1).
      if (getSettings()?.contextMenu && event.isTrusted && messenger.isAlive()) messenger.menuOpened(menuPointer);
    }, true);

    // --- Hotkeys (KEY-1) ---
    // The hotkey is ours, so the page sees neither the press nor the release of its key.
    for (const type of ['keydown', 'keyup']) {
      win.addEventListener(type, (event) => {
        const settings = getSettings();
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

    // --- Messages from background (relay & queries) ---
    messenger.onMessage((message, sender, sendResponse) => {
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
  }

  const api = { MODIFIER_KEYS, createTriggers };
  (globalThis.Poplet ??= {}).triggers = api;
  if (typeof module === 'object') module.exports = api;
})();
