(() => {
  const { engineUrl, hostnameOf, isSearchable, isWebUrl, menuTitle, withoutTracking } = typeof require === 'function'
    ? require('./url.js') : globalThis.Poplet.url;
  const { MIN_SIZE, readSettings } = typeof require === 'function'
    ? require('./settings.js') : globalThis.Poplet.settings;
  const { updateStored } = typeof require === 'function'
    ? require('./state.js') : globalThis.Poplet.state;
  const { displayOf, halfOf, isResize, moveInside, place } = typeof require === 'function'
    ? require('./placement.js') : globalThis.Poplet.placement;
  const { MSG, createBackgroundMessenger } = typeof require === 'function'
    ? require('./protocol.js') : globalThis.Poplet.protocol;

  const WEB_PAGES = ['http://*/*', 'https://*/*'];

  function boundsOf({ left, top, width, height }) {
    return { left, top, width, height };
  }

  function createBackground(host) {
    const { windows, tabs, display, storage, contextMenus, action, runtime, extension, locks } = host;
    const messenger = host.messenger ?? createBackgroundMessenger(tabs);
    const clock = host.clock ?? {
      now: () => Date.now(),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
    };
    const delay = (ms) => new Promise((resolve) => clock.setTimeout(resolve, ms));
    const NO_PAGE = runtime.getURL('no-page.html');

    async function loadSettings() {
      return readSettings(await storage.sync.get());
    }

    async function getPopups() {
      return (await storage.session.get({ popups: {} })).popups;
    }

    // Open popups by window id: { kind: 'link' or 'page', pinned, sourceWindowId, tabId, width, height, dimmedTabId,
    // url, bounds, moved, wasPinnedTab }, with closing: true once Poplet closes it. The size is the one Poplet or the user
    // gave it last, without maximizing or snapping. dimmedTabId is the tab of the source page until the source window gets
    // focus. url, bounds and moved are for reopen: an incognito popup has no url, bounds are those before maximizing or
    // minimizing, and moved is a newer place that can still be a step on the way to another one.
    // A popup that is not in here is foreign.
    function updatePopups(change) {
      return updateStored(storage.session, 'popups', {}, change, locks);
    }

    // Changes one popup, if it is still open.
    function updatePopup(windowId, change) {
      return updatePopups((popups) => (
        windowId in popups ? { ...popups, [windowId]: { ...popups[windowId], ...change(popups[windowId]) } } : popups));
    }

    // Takes a popup off the record and gives what was there.
    async function forgetPopup(windowId) {
      let popup;
      await updatePopups(({ [windowId]: taken, ...others }) => {
        popup = taken;
        return others;
      });
      return popup;
    }

    // ACT-3: the closed popups, the last one first.
    function updateClosed(change) {
      return updateStored(storage.session, 'closedPopups', [], change, locks);
    }

    // Window ids, the last focused first. Windows not focused since the extension started are missing.
    function updateFocusOrder(change) {
      return updateStored(storage.session, 'focusOrder', [], change, locks);
    }

    // A tab that a popup opens in a normal window gives that window the focus, sometimes before its opener
    // has been looked up. One lock for both events makes the focus wait for the tab.
    function inOrder(task) {
      return locks.request('tabs and focus', task);
    }

    // Tells the frames of a tab whether they are in one of Poplet's popups, whether that is pinned, and whether they are
    // in a pinned tab.
    async function tellIfInPopup(tabId, frames = {}) {
      const { windowId, title, pinned: isPinnedTab } = await tabs.get(tabId);
      const popup = (await getPopups())[windowId];
      messenger.sendInPopup(tabId, { inPopup: Boolean(popup), pinned: popup?.pinned, isPinnedTab, title }, frames);
    }

    // Tells the page of a pinned popup the title its window got, which a PDF cannot see.
    async function tellTitle({ id, windowId }, title) {
      if (!(await getPopups())[windowId]?.pinned) return;
      await messenger.sendTitle(id, title);
    }

    async function setDimming(tabId, isDimmed) {
      const { dim, dimAmount } = await loadSettings();
      await messenger.sendDim(tabId, isDimmed && dim ? dimAmount : 0);
    }

    // ACT-4: the user is back in the source window of these popups. One that opened since then dims its page.
    async function endDimming(windowId, popupsThen) {
      // The source page can have left the source window, for example with a popup that was promoted.
      const windowTabs = await tabs.query({ windowId });
      await updatePopups((popups) => Object.fromEntries(Object.entries(popups).map(([id, popup]) => {
        const isSource = popup.sourceWindowId === windowId || windowTabs.some((tab) => tab.id === popup.dimmedTabId);
        return [id, id in popupsThen && isSource ? { ...popup, dimmedTabId: undefined } : popup];
      })));
    }

    async function focusLastPopup() {
      const popups = await getPopups();
      const { focusOrder = [] } = await storage.session.get('focusOrder');
      const id = focusOrder.find((windowId) => windowId in popups);
      if (id) await windows.update(id, { focused: true }).catch(() => {}); // closed by now
    }

    async function closePopup(windowId) {
      if (!(windowId in await getPopups())) return;
      await updatePopup(windowId, () => ({ closing: true }));
      await windows.remove(windowId);
    }

    async function autoClose(popups) {
      const settings = await loadSettings();
      if (!settings.autoClose) return;
      for (const { id, state, tabs: windowTabs } of await windows.getAll({ populate: true })) {
        if (popups[id]?.kind !== 'link' || popups[id].pinned || state === 'minimized') continue;
        if (settings.keepAudible && windowTabs.some((tab) => tab.audible)) continue;
        closePopup(id);
      }
    }

    async function onFocus(windowId, focusedAt) {
      // First of all, so that a popup which is still opening is not among them.
      const popups = await getPopups();
      await inOrder(async () => {
        if ((await windows.get(windowId)).type !== 'normal') {
          const activeTabs = await tabs.query({ active: true, windowType: 'normal' });
          await endDimming(windowId, popups);
          return updateStored(storage.session, 'activeTabIds', [], () => activeTabs.map((tab) => tab.id), locks);
        }
        const { popupTab } = await storage.session.get({ popupTab: { createdAt: 0 } });
        await updateStored(storage.session, 'popupTab', undefined, () => ({ createdAt: 0 }), locks);
        if (focusedAt - popupTab.createdAt > 1000) return Promise.all([endDimming(windowId, popups), autoClose(popups)]);
        // The user is still in the popup. With the focus left here, going back would give no event to close it on.
        if (popupTab.leavesFocus) await focusLastPopup();
      });
    }

    // OPEN-4: a tab opened from a popup. One in the background, or that the user opened in a new window, stays where
    // it is. Any other becomes a popup.
    // `active` and `index` come from the event, because a next tab can be there by now. The opener comes from the open
    // tabs, because Edge leaves it out of the event.
    async function onTabCreatedOrdered(createdAt, { id, windowId, index, active, status, incognito }, popupsBefore, openTabs) {
      const tab = openTabs.find((openTab) => openTab.id === id);
      const hasTab = (popupId) => openTabs.some((openTab) => openTab.windowId === Number(popupId));
      // A tab forgets its opener when that one closes. Then it was the popup that was on record when the tab came,
      // has no tab now, and was not being closed by Poplet: that is the user going back. A tab that is gone itself
      // can be from any popup.
      const [openerId, opener] = (tab?.openerTabId
        ? Object.entries({ ...popupsBefore, ...await getPopups() }).find(([, { tabId }]) => tabId === tab.openerTabId)
        : Object.entries(popupsBefore).find(([popupId, { closing }]) => !closing && !(tab && hasTab(popupId)))) ?? [];
      if (!openerId) return;
      if ((await windows.get(windowId)).type !== 'normal') return;
      // The first tab of a new window. One that the user opens is already loading when it is created, one that a
      // script opens is still empty.
      const isUsersWindow = active && index === 0 && status === 'loading';
      const record = (leavesFocus) => updateStored(storage.session, 'popupTab', undefined, () => ({ createdAt, leavesFocus }), locks);
      // Until the popup is open, because the tab can close before that.
      await record(!isUsersWindow);
      if (!tab || !active || isUsersWindow) return;
      // Left alone, the browser would pick a neighbour of the tab that leaves, not the tab the user was on.
      const { activeTabIds } = await storage.session.get({ activeTabIds: [] });
      const windowTabs = await tabs.query({ windowId });
      const previous = windowTabs.find((windowTab) => activeTabIds.includes(windowTab.id));
      if (previous) await tabs.update(previous.id, { active: true });
      // The tab brought its window in front of the opener. Without this, closing the new popup would focus that window,
      // and auto-close would take the opener too.
      await windows.update(Number(openerId), { focused: true }).catch(() => {}); // closed by now
      await openPopup({ tabId: id }, 'link', { id: opener.tabId, windowId: Number(openerId), incognito });
      await record(false);
    }

    // Asks the page where its menu was. A busy one can take seconds to answer: then what it told at the right-click counts,
    // unless the last menu was elsewhere.
    function menuPointer(tabId, frameId) {
      const answer = messenger.askMenuPointer(tabId, frameId);
      const told = delay(50).then(async () => {
        const { lastMenu } = await storage.session.get('lastMenu');
        return lastMenu?.tabId === tabId && lastMenu.frameId === frameId ? lastMenu.pointer : answer;
      });
      return Promise.race([answer, told]);
    }

    // A click that does nothing says why on the icon of its tab, until a click that works or another page.
    async function showProblem(tabId, problem) {
      await action.setBadgeText({ tabId, text: problem ? '!' : '' });
      await action.setTitle({ tabId, title: problem });
    }

    // ENG-1: an item that does not fit is taken out, not hidden. The browser counts hidden items too when it
    // decides to put the items of an extension in a submenu.
    async function offer(item, fits) {
      if (!fits) return contextMenus.remove(item.id).catch(() => {}); // rejects when it is not there
      // Only the title can change. The update rejects when the item is not there.
      await contextMenus.update(item.id, { title: item.title }).catch(() => contextMenus.create(item));
    }

    async function showForWindow(windowId) {
      const { contextMenu, incognitoItem } = await loadSettings();
      if (!contextMenu) return;
      const { id, type, incognito } = await (windowId ? windows.get(windowId) : windows.getLastFocused());
      const popups = await getPopups();
      // OPEN-2: from an incognito window every popup is incognito.
      await offer({ id: 'openIncognito', title: 'Open in incognito popup', contexts: ['link'], targetUrlPatterns: WEB_PAGES }, incognitoItem && !incognito);
      await offer({ id: 'openPage', title: 'Open page in popup', contexts: ['page'] }, type === 'normal');
      const contexts = ['page', 'selection', 'link', 'editable', 'image', 'video', 'audio'];
      await offer({ id: 'promote', title: 'Move popup to a tab', contexts }, id in popups);
      await offer({ id: 'pin', title: popups[id]?.pinned ? 'Unpin popup' : 'Pin popup', contexts }, id in popups);
      await offer({ id: 'size-mobile', title: 'Mobile size', contexts }, id in popups);
      await offer({ id: 'size-half', title: 'Half screen', contexts }, id in popups);
      await offer({ id: 'size-default', title: 'Default size', contexts }, id in popups);
    }

    // Makes the items that the options ask for. In one queue with their updates, so that no item is made
    // twice and the last build wins.
    function buildMenu() {
      return locks.request('menu', async () => {
        const { contextMenu, engines } = await loadSettings();
        await contextMenus.removeAll();
        if (!contextMenu) return;
        contextMenus.create({
          id: 'openTarget',
          title: 'Open in popup',
          contexts: ['link', 'image'],
          targetUrlPatterns: WEB_PAGES,
        });
        // ENG-1: one engine is one item, several are a submenu.
        const parentId = engines.length > 1 ? 'search' : undefined;
        if (parentId) contextMenus.create({ id: parentId, title: 'Search in popup', contexts: ['selection'] });
        engines.forEach(({ name }, index) => contextMenus.create({
          id: `engine-${index}`, parentId, title: parentId ? menuTitle(name) : `Search with ${menuTitle(name)}`, contexts: ['selection'],
        }));
        await showForWindow();
      });
    }

    // Offers what fits the focused window. Runs one at a time, so that the last change of focus wins.
    function updateMenu(windowId) {
      return locks.request('menu', () => showForWindow(windowId));
    }

    async function rememberClosed(windowId) {
      const { url, kind, pinned, bounds, moved } = await forgetPopup(windowId) ?? {};
      if (url) await updateClosed((closed) => [{ url, kind, pinned, bounds: moved ?? bounds }, ...closed].slice(0, 10));
    }

    async function reopen(sourceTab) {
      // Both events can have started the worker: a popup that is on its way out goes on the list first.
      await locks.request('popups', () => {});
      let popup;
      await updateClosed(([last, ...others]) => {
        popup = last;
        return others;
      });
      if (popup) await openPopup({ url: popup.url }, popup.kind, sourceTab, undefined, popup);
    }

    function rememberUrl({ windowId, url, incognito }) {
      // A popup that got no page has nothing to reopen.
      if (url && !incognito) return updatePopup(windowId, () => ({ url: url === NO_PAGE ? undefined : url }));
    }

    // Ephemeral settle timers for popups currently being moved or resized (holds no durable state across worker stops).
    const boundsPending = new Map();

    // The window once a change of its bounds is complete, or undefined if superseded or closed by then. A drag
    // reports every step, and on Linux the event can come before the change of state that belongs to it.
    function settledWindow(id) {
      const prev = boundsPending.get(id);
      if (prev) {
        clock.clearTimeout?.(prev.timer);
        prev.resolve(undefined);
      }
      const version = (prev?.version ?? 0) + 1;
      return new Promise((resolve) => {
        const timer = clock.setTimeout(async () => {
          if (boundsPending.get(id)?.version !== version) return resolve(undefined);
          boundsPending.delete(id);
          resolve(await windows.get(id).catch(() => undefined));
        }, 300);
        boundsPending.set(id, { version, timer, resolve });
      });
    }

    function rememberBounds(popup) {
      return updatePopup(popup.id, ({ bounds }) => ({ bounds: popup.state === 'normal' ? boundsOf(popup) : bounds, moved: undefined }));
    }

    // Saves the size of a popup that the user resized, by the site it shows or as the default size.
    async function rememberSize({ id, width, height }, popup) {
      if (popup.width !== width || popup.height !== height) return;
      const [tab] = await tabs.query({ windowId: id });
      if (!tab) return;

      const { workArea } = displayOf(await display.getInfo(), popup);
      let resized = false;
      await updatePopups((popups) => {
        resized = id in popups && isResize(popups[id], popup, workArea);
        return resized ? { ...popups, [id]: { ...popups[id], width, height } } : popups;
      });
      if (!resized) return;

      const settings = await loadSettings();
      const hostname = hostnameOf(tab.url || tab.pendingUrl);
      if (settings.rememberSize === 'one') {
        await storage.sync.set({ defaultWidth: Math.max(width, MIN_SIZE), defaultHeight: Math.max(height, MIN_SIZE) });
      } else if (settings.rememberSize === 'site' && !popup.incognito && hostname) {
        await updateStored(storage.local, 'siteSizes', {}, (sizes) => ({ ...sizes, [hostname]: { width, height } }), locks);
      }
    }

    async function promoteIfMaximized(popup) {
      if (popup.state !== 'maximized' || !(await loadSettings()).promoteOnMaximize) return;
      const [tab] = await tabs.query({ windowId: popup.id });
      if (tab) await promote(tab);
    }

    function setLastMenu(entry) {
      return locks.request('lastMenu', () => storage.session.set({ lastMenu: entry }));
    }

    function clearLastMenuForTab(tabId) {
      return locks.request('lastMenu', async () => {
        const { lastMenu } = await storage.session.get('lastMenu');
        if (lastMenu?.tabId === tabId) await storage.session.remove('lastMenu');
      });
    }

    async function toggle(tab) {
      if (!await promote(tab)) await openPage(tab);
    }

    // OPEN-2: opens a search for the text with the engine at this place in the list, if there is both.
    async function search(text, sourceTab, index = 0, pointer) {
      const engine = (await loadSettings()).engines[index];
      if (engine && isSearchable(text)) await openPopup({ url: engineUrl(engine.url, text) }, 'link', sourceTab, pointer);
    }

    async function togglePin({ id, windowId }) {
      await updatePopup(windowId, ({ pinned }) => ({ pinned: !pinned }));
      await tellIfInPopup(id);
    }

    // ACT-5: gives a popup one of the preset sizes: 'mobile', 'half' or 'default'.
    async function resize({ windowId, url }, preset) {
      if (!(windowId in await getPopups())) return;
      const [win, displays, settings] = await Promise.all([windows.get(windowId), display.getInfo(), loadSettings()]);
      const { workArea } = displayOf(displays, win);
      const size = {
        mobile: { width: 390, height: 844 },
        default: { width: settings.defaultWidth, height: settings.defaultHeight },
      }[preset];
      const bounds = size ? moveInside(workArea, { left: win.left, top: win.top, ...size }) : halfOf(workArea, win);
      // On record first, so that rememberSize() does not take it for a resize by hand.
      await updatePopup(windowId, () => ({ width: bounds.width, height: bounds.height }));
      await windows.update(windowId, { state: 'normal', ...bounds });

      const hostname = hostnameOf(url);
      if (!size || settings.rememberSize !== 'site' || win.incognito || !hostname) return;
      await updateStored(storage.local, 'siteSizes', {}, ({ [hostname]: before, ...others }) => (
        preset === 'default' ? others : { ...others, [hostname]: size }), locks);
    }

    // Turns a tab of a normal window into a page popup.
    async function openPage(tab, pointer) {
      if ((await windows.get(tab.windowId)).type !== 'normal') return;
      const { duplicatePage } = await loadSettings();
      const { id } = duplicatePage ? await tabs.duplicate(tab.id) : tab;
      await openPopup({ tabId: id }, 'page', tab, pointer);
    }

    // The open window a promoted tab goes to: the source window, otherwise the last focused normal one.
    async function homeOf({ sourceWindowId }, incognito) {
      const normal = { windowTypes: ['normal'] };
      const open = (await windows.getAll(normal))
        .filter((win) => win.incognito === incognito).map(({ id }) => id);
      if (open.includes(sourceWindowId)) return sourceWindowId;
      // The browser names only one window, and that one can be on the other side of incognito.
      const { focusOrder = [] } = await storage.session.get('focusOrder');
      const last = await windows.getLastFocused(normal).catch(() => undefined); // rejects when there is none
      return [...focusOrder, last?.id].find((id) => open.includes(id)) ?? open.at(-1);
    }

    // Moves the tab of a popup into a normal window. Resolves false when the tab is not in a popup.
    async function promote(tab) {
      // Taking the record out first makes sure a popup is promoted only once.
      const popup = await forgetPopup(tab.windowId);
      if (!popup) return false;
      const windowId = await homeOf(popup, tab.incognito);
      if (windowId === undefined) {
        await windows.create({ tabId: tab.id, incognito: tab.incognito });
      } else {
        await tabs.move(tab.id, { windowId, index: -1 });
        await tabs.update(tab.id, { active: true });
        await windows.update(windowId, { focused: true });
      }
      // The browser unpins a tab that moves into a popup.
      if (popup.wasPinnedTab) await tabs.update(tab.id, { pinned: true });
      return true;
    }

    // Opens a popup for a link or an image that the user picked.
    async function openLink(url, sourceTab, pointer) {
      const { stripTracking } = await loadSettings();
      await openPopup({ url: stripTracking ? withoutTracking(url) : url }, 'link', sourceTab, pointer);
    }

    // OPEN-1: a link to a download leaves its popup empty, without an event and without content scripts, so that Esc does
    // nothing there. Such a tab is done loading and has no address. It does not close by itself, because that would take
    // the "Save as" dialog of the browser with it.
    // shortcut: an incognito tab cannot show a page of the extension and stays empty, use the "split" mode if that matters.
    async function showIfNoPage(tabId) {
      for (;;) {
        const { url, pendingUrl, status } = await tabs.get(tabId).catch(() => ({ url: 'closed' }));
        if (url) return;
        if (status === 'complete' && !pendingUrl) break;
        // Asking also keeps the worker from being stopped.
        await delay(200);
      }
      await tabs.update(tabId, { url: NO_PAGE }).catch(() => {});
    }

    // A tab that a page has just opened by script has no address for its first milliseconds, and never gets
    // one when the script gave none.
    async function addressOf(tabId) {
      for (let tries = 0; tries < 10; tries++) {
        const { url, pendingUrl } = await tabs.get(tabId);
        if (url || pendingUrl) return url || pendingUrl;
        await delay(10);
      }
    }

    // Opens a popup that shows { url }, or takes over the live tab { tabId }. The pointer is the
    // { x, y } on the screen where the trigger was, if it had one. A popup that is reopened has the bounds and the pin
    // it was closed with.
    async function openPopup(content, kind, sourceTab, pointer, { bounds, pinned } = {}) {
      const [source, displays, settings] = await Promise.all([
        // The source can be a popup that has closed itself.
        windows.get(sourceTab.windowId).catch(() => windows.getLastFocused()),
        display.getInfo(),
        loadSettings(),
      ]);
      const { workArea } = displayOf(displays, bounds ?? (pointer ? { left: pointer.x, top: pointer.y, width: 0, height: 0 } : source));
      const { siteSizes = {} } = settings.rememberSize === 'site' ? await storage.local.get('siteSizes') : {};
      const url = content.url ?? await addressOf(content.tabId);
      const hostname = hostnameOf(url);
      // A site can be called "constructor", which every object has.
      const size = Object.hasOwn(siteSizes, hostname) ? siteSizes[hostname]
        : { width: settings.defaultWidth, height: settings.defaultHeight };
      const popup = await windows.create({
        ...content,
        type: 'popup',
        incognito: sourceTab.incognito,
        ...bounds ? moveInside(workArea, bounds) : place(workArea, size, settings.position, pointer),
      });
      // A page that moved into its own popup leaves no source page to dim.
      const isSourceTab = content.tabId === sourceTab.id;
      await updatePopups((popups) => ({
        ...popups,
        [popup.id]: {
          kind,
          pinned,
          sourceWindowId: source.id,
          tabId: popup.tabs[0].id,
          url: popup.incognito ? undefined : url,
          width: popup.width,
          height: popup.height,
          bounds: boundsOf(popup),
          dimmedTabId: isSourceTab ? undefined : sourceTab.id,
          wasPinnedTab: isSourceTab && sourceTab.pinned,
        },
      }));
      // The page can have gone on to another address before the popup was on record.
      await rememberUrl(await tabs.get(popup.tabs[0].id).catch(async (error) => {
        // Closed before it was on record, so the event of that found nothing to take off.
        await rememberClosed(popup.id);
        throw error;
      }));
      await tellIfInPopup(popup.tabs[0].id);
      // Not awaited: a tab opened from a popup holds up inOrder() until this function is done, and a server can take minutes.
      if (url) showIfNoPage(popup.tabs[0].id);
    }

    // The page has dimmed itself at the click. Without a popup nothing else would end that.
    async function openFromPage({ url, pointer }, tab) {
      try {
        await openLink(url, tab, pointer);
      } catch (error) {
        await setDimming(tab.id, Object.values(await getPopups()).some((popup) => popup.dimmedTabId === tab.id));
        throw error;
      }
    }

    return {
      onMessage(message, sender) {
        if (message.type === MSG.OPEN && isWebUrl(message.url)) return openFromPage(message, sender.tab);
        if (message.type === MSG.SEARCH) return search(message.text, sender.tab, 0, message.pointer);
        // Frames of a tab have no other way to talk to each other.
        if (message.type === MSG.DRAGGED || message.type === MSG.DOUBLE_TAP) return messenger.relayToTab(sender.tab.id, message);
        if (message.type === MSG.HOTKEY_TOGGLE) return toggle(sender.tab);
        if (message.type === MSG.HOTKEY_SEARCH) return search(message.text, sender.tab);
        if (message.type === MSG.HOTKEY_PIN) return togglePin(sender.tab);
        if (message.type === MSG.HOTKEY_REOPEN) return reopen(sender.tab);
        if (message.type === MSG.IN_POPUP_QUERY) return tellIfInPopup(sender.tab.id, { documentId: sender.documentId });
        if (message.type === MSG.CLOSE_POPUP) return closePopup(sender.tab.windowId);
        if (message.type === MSG.MENU_OPENED) {
          return setLastMenu({ pointer: message.pointer, tabId: sender.tab?.id, frameId: sender.frameId });
        }
      },

      // The tab of a popup goes before its window does. A window that goes without its tab was not closed: the tab lives
      // on in another window.
      onTabRemoved(tabId, { windowId }) {
        return rememberClosed(windowId);
      },

      onWindowRemoved(windowId) {
        return Promise.all([
          forgetPopup(windowId),
          updateFocusOrder((ids) => ids.filter((id) => id !== windowId)),
        ]);
      },

      onWindowFocusChanged(windowId) {
        if (windowId === windows.WINDOW_ID_NONE) return;
        return Promise.all([
          onFocus(windowId, clock.now()),
          updateMenu(windowId),
          updateFocusOrder((ids) => [windowId, ...ids.filter((id) => id !== windowId)]),
        ]);
      },

      onTabCreated(tab) {
        const createdAt = clock.now();
        // Not in the queue: a popup that closes itself right after opening the tab is soon off the record.
        // Under the lock of the record, so that a popup whose tab went before this one came is already off it.
        const popupsNow = locks.request('popups', getPopups);
        const lookups = Promise.all([popupsNow, tabs.query({})]);
        return inOrder(async () => onTabCreatedOrdered(createdAt, tab, ...await lookups));
      },

      onTabAttached(tabId) {
        return tellIfInPopup(tabId);
      },

      onTabUpdated(tabId, { url, title, status, pinned }, tab) {
        // The next page in the tab has had no menu. Only clear the cache if the menu was opened in this tab.
        if (url || status === 'loading') clearLastMenuForTab(tabId);
        if (url) rememberUrl(tab);
        if (title) tellTitle(tab, title);
        if (pinned !== undefined) tellIfInPopup(tabId);
      },

      async onWindowBoundsChanged(win) {
        if (win.type !== 'popup') return;
        const markMoved = win.state === 'normal'
          ? updatePopup(win.id, () => ({ moved: boundsOf(win) }))
          : Promise.resolve();
        const popup = await settledWindow(win.id);
        await markMoved;
        if (!popup) return;
        await Promise.all([promoteIfMaximized(popup), rememberSize(win, popup), rememberBounds(popup)]);
      },

      async onContextMenuClicked({ menuItemId, linkUrl, srcUrl, selectionText, frameId = 0 }, clickedTab) {
        // A click inside a PDF viewer can come without a real tab. It was in the tab in front.
        const hasTab = clickedTab?.id >= 0;
        const tab = hasTab ? clickedTab : (await tabs.query({ active: true, lastFocusedWindow: true }))[0];
        if (menuItemId === 'promote') return promote(tab);
        if (menuItemId === 'pin') return togglePin(tab);
        if (menuItemId.startsWith('size-')) return resize(tab, menuItemId.slice('size-'.length));
        // A page without content scripts has no pointer position to give, and the page around a PDF viewer an old one.
        const pointer = hasTab ? await menuPointer(tab.id, frameId) : undefined;
        if (menuItemId === 'openPage') return openPage(tab, pointer);
        // OPEN-2: an image inside a link opens the link.
        const url = linkUrl ?? srcUrl;
        if (menuItemId === 'openTarget') {
          // The browser offers the item for the address of an image, whatever the link around it is.
          if (isWebUrl(url)) openLink(url, tab, pointer);
          await showProblem(tab.id, isWebUrl(url) ? '' : 'The link of this image is not a web address, so it cannot open in a popup.');
        }
        if (menuItemId === 'openIncognito') {
          // Without this the browser still opens a window, but keeps from Poplet which one, so that nothing could close it.
          const isAllowed = await extension.isAllowedIncognitoAccess();
          if (isAllowed) openLink(url, { ...tab, incognito: true }, pointer);
          await showProblem(tab.id, isAllowed ? '' : 'To open links in incognito popups, allow Poplet in incognito (InPrivate) on the extensions page of the browser.');
        }
        if (menuItemId.startsWith('engine-')) return search(selectionText, tab, Number(menuItemId.slice('engine-'.length)), pointer);
      },

      async onActionClicked(tab) {
        const { toolbarIcon, engines } = await loadSettings();
        if (toolbarIcon !== 'search') await showProblem(tab.id, '');
        if (toolbarIcon === 'options') return runtime.openOptionsPage();
        if (toolbarIcon === 'page') return openPage(tab);
        // A page without content scripts gives an error, a page with nothing selected no answer.
        const text = await messenger.askSelection(tab.id);
        let problem = '';
        if (!engines.length) problem = 'No engine to search with. Add one on the options page.';
        else if (!text) problem = 'No selected text to search. Poplet cannot read browser pages or extension stores.';
        await showProblem(tab.id, problem);
        if (!problem) await search(text, tab);
      },

      onInstalled: () => buildMenu(),
      onStartup: () => buildMenu(),

      async onSyncStorageChanged({ contextMenu, incognitoItem, engines, dim, dimAmount }) {
        if (contextMenu || incognitoItem || engines) buildMenu();
        if (dim || dimAmount) {
          for (const { dimmedTabId } of Object.values(await getPopups())) if (dimmedTabId) setDimming(dimmedTabId, true);
        }
      },

      onSessionStorageChanged({ popups }) {
        if (!popups) return;
        updateMenu();
        // Dimming follows the record of open popups, so it ends however a popup leaves that record.
        const { oldValue: before = {}, newValue: after = {} } = popups;
        for (const id of Object.keys({ ...before, ...after })) {
          if (before[id]?.dimmedTabId === after[id]?.dimmedTabId) continue;
          const tabId = before[id]?.dimmedTabId ?? after[id].dimmedTabId;
          setDimming(tabId, Object.values(after).some((popup) => popup.dimmedTabId === tabId));
        }
      },
    };
  }

  const api = { createBackground };
  (globalThis.Poplet ??= {}).background = api;
  if (typeof module === 'object') module.exports = api;
})();
