const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MSG, createBackgroundMessenger, createPageMessenger } = require('../../extension/lib/protocol.js');

test('page messenger sends typed payloads and ignores calls after extension reload', () => {
  const sent = [];
  const runtime = {
    id: 'ext-1',
    sendMessage: (msg) => { sent.push(msg); return Promise.resolve(); },
    connect: () => ({ onDisconnect: { addListener: () => {} }, disconnect: () => {} }),
    onMessage: { addListener: () => {} },
  };
  const page = createPageMessenger(runtime);

  page.open('https://example.com', { x: 10, y: 20 });
  page.search('hello', { x: 1, y: 2 });
  page.hotkey(MSG.HOTKEY_SEARCH, 'hello');
  page.hotkey(MSG.HOTKEY_PIN);
  page.menuOpened({ x: 5, y: 6 });
  page.wake();
  page.askInPopup();
  page.closePopup();

  assert.deepEqual(sent, [
    { type: MSG.OPEN, url: 'https://example.com', pointer: { x: 10, y: 20 } },
    { type: MSG.SEARCH, text: 'hello', pointer: { x: 1, y: 2 } },
    { type: MSG.HOTKEY_SEARCH, text: 'hello' },
    { type: MSG.HOTKEY_PIN },
    { type: MSG.MENU_OPENED, pointer: { x: 5, y: 6 } },
    { type: MSG.WAKE },
    { type: MSG.IN_POPUP_QUERY },
    { type: MSG.CLOSE_POPUP },
  ]);

  runtime.id = undefined;
  page.wake();
  assert.equal(sent.length, 8);
});

test('background messenger formats tab messages and swallows missing-receiver errors', async () => {
  const calls = [];
  const tabs = {
    sendMessage: (tabId, message, options) => {
      calls.push({ tabId, message, options });
      if (message.type === MSG.SELECTION_QUERY) return Promise.reject(new Error('no receiver'));
      if (message.type === MSG.MENU_POINTER_QUERY) return Promise.resolve({ x: 12, y: 34 });
      return Promise.reject(new Error('closed'));
    },
  };
  const bg = createBackgroundMessenger(tabs);

  bg.sendInPopup(7, { inPopup: true, pinned: false, isPinnedTab: false, title: 'Hi' }, { documentId: 'doc-1' });
  await bg.sendTitle(7, 'Doc');
  await bg.sendDim(7, 25);
  assert.deepEqual(await bg.askMenuPointer(7, 2), { x: 12, y: 34 });
  assert.equal(await bg.askSelection(7), undefined);

  assert.deepEqual(calls.map(({ tabId, message, options }) => [tabId, message.type, options]), [
    [7, MSG.IN_POPUP, { documentId: 'doc-1' }],
    [7, MSG.TITLE, { frameId: 0 }],
    [7, MSG.DIM, { frameId: 0 }],
    [7, MSG.MENU_POINTER_QUERY, { frameId: 2 }],
    [7, MSG.SELECTION_QUERY, undefined],
  ]);
});
