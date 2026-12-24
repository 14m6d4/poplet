const { test, expect, popups, windows, focusWindow } = require('./fixtures.js');

test.beforeEach(async ({ page, site, worker }) => {
  await page.goto(`${site}/form.html`);
});

// No API tells which context menu items are shown, so the service worker keeps what it is told to
// show. Call this again after a stop of the worker.
async function watchMenu(worker) {
  await worker.evaluate(() => {
    globalThis.shown = {};
    const update = chrome.contextMenus.update.bind(chrome.contextMenus);
    chrome.contextMenus.update = async (id, changes) => {
      await update(id, changes);
      if ('visible' in changes) shown[id] = changes.visible;
    };
  });
}
const menu = (worker) => worker.evaluate(() => shown);

// Clicks an item of the context menu, which no test can do by hand.
function clickMenu(worker, menuItemId, windowId) {
  return worker.evaluate(async ([item, id]) => {
    const [tab] = await chrome.tabs.query({ windowId: id, active: true });
    chrome.contextMenus.onClicked.dispatch({ menuItemId: item }, tab);
  }, [menuItemId, windowId]);
}

test('OPEN-3, ACT-1: the context menu turns a page into a popup and back', async ({ context, page, site, worker }) => {
  await context.newPage(); // keeps the source window open
  await page.bringToFront();
  const [source] = await windows(worker);
  await clickMenu(worker, 'openPage', source.id);
  await expect.poll(() => popups(worker)).toMatchObject([{ url: `${site}/form.html` }]);
  await clickMenu(worker, 'promote', (await popups(worker))[0].id);
  await expect.poll(() => popups(worker)).toEqual([]);
  expect(await windows(worker)).toMatchObject([{ id: source.id }]);
});

test('OPEN-3, ACT-1: a page is offered the popup and a popup is offered the tab, also after a stop of the service worker', async ({ context, page, options, worker, stopWorker }) => {
  await context.newPage();
  await page.bringToFront();
  const [source] = await windows(worker);
  await watchMenu(worker);
  await focusWindow(worker, source.id);
  await expect.poll(() => menu(worker)).toEqual({ openPage: true, promote: false });

  await page.keyboard.press('Alt+P');
  await expect.poll(() => popups(worker)).toHaveLength(1);
  await expect.poll(() => menu(worker)).toEqual({ openPage: false, promote: true });

  await stopWorker();
  await options.evaluate(() => { chrome.runtime.sendMessage({ type: 'wake' }); }); // evaluate() on a stopped worker waits
  await watchMenu(worker);
  await focusWindow(worker, source.id);
  await expect.poll(() => menu(worker)).toEqual({ openPage: true, promote: false });
  await focusWindow(worker, (await popups(worker))[0].id);
  await expect.poll(() => menu(worker)).toEqual({ openPage: false, promote: true });
});

test('OPEN-3: the context menu is right again after a browser restart', async ({ worker }) => {
  await watchMenu(worker);
  await worker.evaluate(() => chrome.runtime.onStartup.dispatch());
  await expect.poll(() => menu(worker)).toEqual({ openPage: true, promote: false });
});

test('CLOSE-4: the context menu offers nothing in a foreign popup and changes nothing there', async ({ page, worker }) => {
  await watchMenu(worker);
  await page.evaluate(() => { open('/sign-in', '', 'popup,width=400,height=400'); });
  await expect.poll(() => popups(worker)).toHaveLength(1);
  const before = await popups(worker);
  await focusWindow(worker, before[0].id);
  await expect.poll(() => menu(worker)).toEqual({ openPage: false, promote: false });
  for (const item of ['openPage', 'promote']) await clickMenu(worker, item, before[0].id);
  await page.waitForTimeout(500);
  expect((await popups(worker)).map(({ id }) => id)).toEqual([before[0].id]);
});
