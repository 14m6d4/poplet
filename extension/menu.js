// POS-1: the browser does not tell where the context menu was opened, so the page keeps that until the
// service worker asks, and also tells it ahead, for when the page is too busy to answer by then. A menu opened with
// the keyboard has no pointer position, and a button below 0.
let menuPointer;

window.addEventListener('contextmenu', (event) => {
  menuPointer = event.button < 0 ? undefined : { x: event.screenX, y: event.screenY };
  // Picking an item takes longer than a start of the worker. Blocked sites too: the menu works there (SITE-1).
  if (settings?.contextMenu && event.isTrusted && chrome.runtime?.id) wakeWorker({ menu: { pointer: menuPointer } });
}, true);

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'menuPointer?') sendResponse(menuPointer);
});
