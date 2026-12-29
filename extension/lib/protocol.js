(() => {
  // Every message exchanged between page scripts and the background service worker.
  const MSG = Object.freeze({
    OPEN: 'open',
    SEARCH: 'search',
    DRAGGED: 'dragged',
    DOUBLE_TAP: 'doubleTap',
    HOTKEY_TOGGLE: 'hotkeyToggle',
    HOTKEY_SEARCH: 'hotkeySearch',
    HOTKEY_PIN: 'hotkeyPin',
    HOTKEY_REOPEN: 'hotkeyReopen',
    IN_POPUP_QUERY: 'inPopup?',
    IN_POPUP: 'inPopup',
    CLOSE_POPUP: 'closePopup',
    WAKE: 'wake',
    MENU_OPENED: 'menuOpened',
    MENU_POINTER_QUERY: 'menuPointer?',
    SELECTION_QUERY: 'selection?',
    DIM: 'dim',
    TITLE: 'title',
  });

  function createPageMessenger(runtime) {
    const isAlive = () => Boolean(runtime?.id);
    const send = (message) => {
      if (!isAlive()) return;
      Promise.resolve(runtime.sendMessage(message)).catch(() => {});
    };

    return {
      isAlive,
      open: (url, pointer) => send({ type: MSG.OPEN, url, pointer }),
      search: (text, pointer) => send({ type: MSG.SEARCH, text, pointer }),
      dragged: (target) => send({ type: MSG.DRAGGED, target }),
      doubleTap: (since) => send({ type: MSG.DOUBLE_TAP, since }),
      hotkey: (action, text) => send(text !== undefined ? { type: action, text } : { type: action }),
      askInPopup: () => send({ type: MSG.IN_POPUP_QUERY }),
      closePopup: () => send({ type: MSG.CLOSE_POPUP }),
      wake: () => send({ type: MSG.WAKE }),
      menuOpened: (pointer) => send({ type: MSG.MENU_OPENED, pointer }),
      connectUnconfirmed(onDisconnect) {
        const port = runtime.connect();
        port.onDisconnect.addListener(onDisconnect);
        return port;
      },
      onMessage(listener) {
        runtime.onMessage.addListener(listener);
      },
    };
  }

  function createBackgroundMessenger(tabs) {
    return {
      // Not awaited: a page that is busy or shows a dialog answers only after that, and openPopup can hold up inOrder().
      sendInPopup(tabId, state, frames = {}) {
        Promise.resolve(tabs.sendMessage(tabId, { type: MSG.IN_POPUP, ...state }, frames)).catch(() => {});
      },
      sendTitle(tabId, title) {
        return Promise.resolve(tabs.sendMessage(tabId, { type: MSG.TITLE, title }, { frameId: 0 })).catch(() => {});
      },
      sendDim(tabId, amount) {
        return Promise.resolve(tabs.sendMessage(tabId, { type: MSG.DIM, amount }, { frameId: 0 })).catch(() => {});
      },
      relayToTab(tabId, message) {
        Promise.resolve(tabs.sendMessage(tabId, message)).catch(() => {});
      },
      askMenuPointer(tabId, frameId) {
        return Promise.resolve(tabs.sendMessage(tabId, { type: MSG.MENU_POINTER_QUERY }, { frameId })).catch(() => undefined);
      },
      askSelection(tabId) {
        return Promise.resolve(tabs.sendMessage(tabId, { type: MSG.SELECTION_QUERY })).catch(() => undefined);
      },
    };
  }

  const api = { MSG, createBackgroundMessenger, createPageMessenger };
  (globalThis.Poplet ??= {}).protocol = api;
  if (typeof module === 'object') module.exports = api;
})();
