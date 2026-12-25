const { test, expect, windows, popups, popupIds, focusWindow, clickMenu, ready, openLinkPopup } = require('./fixtures.js');

let normalId;

test.beforeEach(async ({ page, site, worker }) => {
  await page.goto(`${site}/source`);
  normalId = (await windows(worker))[0].id;
});

// What the browser shows as the title of the window.
const expectTitle = (worker, windowId, title) => expect.poll(
  () => worker.evaluate(async (id) => (await chrome.tabs.query({ windowId: id }))[0]?.title, windowId)).toBe(title);

async function openPinned(page, worker, url, title) {
  const opened = await openLinkPopup(page, worker, url);
  await opened.popup.keyboard.press('Alt+K');
  await expectTitle(worker, opened.id, `📌 ${title}`);
  return opened;
}

test('ACT-2, CLOSE-1, CLOSE-2: a pinned popup survives auto-close and still closes on Esc', async ({ page, site, worker }) => {
  const { popup, id } = await openPinned(page, worker, `${site}/one`, '/one');
  await openLinkPopup(page, worker, `${site}/two`);
  await focusWindow(worker, normalId);
  await expect.poll(() => popupIds(worker)).toEqual([id]);
  await page.waitForTimeout(300);
  expect(await popups(worker)).toMatchObject([{ id }]);
  await popup.keyboard.down('Escape');
  await expect.poll(() => popups(worker)).toEqual([]);
});

test('ACT-2, CLOSE-1: an unpinned popup has its own title back and is closed again', async ({ page, site, worker }) => {
  const { popup, id } = await openPinned(page, worker, `${site}/one`, '/one');
  await popup.keyboard.press('Alt+K');
  await expectTitle(worker, id, '/one');
  await focusWindow(worker, normalId);
  await expect.poll(() => popups(worker)).toEqual([]);
});

test('ACT-2, CLOSE-1: a pin outlives a stop of the service worker', async ({ page, site, worker, options, stopWorker }) => {
  await page.bringToFront();
  const { id } = await openPinned(page, worker, `${site}/one`, '/one');
  await stopWorker();
  await options.evaluate(() => chrome.runtime.sendMessage({})); // starts it again
  await focusWindow(worker, normalId);
  await page.waitForTimeout(500);
  expect(await popups(worker)).toMatchObject([{ id }]);
});

test('ACT-2, CLOSE-4: pin does nothing in a foreign popup or a normal window', async ({ context, page, worker }) => {
  const opened = context.waitForEvent('page');
  await page.evaluate(() => { open('/sign-in', '', 'popup,width=400,height=400'); });
  const foreign = await opened;
  await foreign.waitForURL('**/sign-in');
  await ready(foreign);
  for (const target of [foreign, page]) await target.keyboard.press('Alt+K');
  await page.waitForTimeout(500);
  expect(await foreign.title()).toBe('/sign-in');
  expect(await page.title()).toBe('/source');
  expect(await popupIds(worker)).toEqual([]);
});

test('ACT-2: the mark stays when the page changes its title, and the last title of the page comes back', async ({ page, site, worker }) => {
  const { popup, id } = await openPinned(page, worker, `${site}/one`, '/one');
  await popup.evaluate(() => { document.title = 'Set'; });
  await expectTitle(worker, id, '📌 Set');
  await popup.evaluate(() => { document.querySelector('title').firstChild.data = 'Edited'; });
  await expectTitle(worker, id, '📌 Edited');
  await popup.evaluate(async () => {
    document.querySelector('title').remove();
    await new Promise((resolve) => setTimeout(resolve, 200));
    document.head.append(Object.assign(document.createElement('title'), { textContent: 'Replaced' }));
  });
  await expectTitle(worker, id, '📌 Replaced');
  await popup.keyboard.press('Alt+K');
  await expectTitle(worker, id, 'Replaced');
  await popup.evaluate(() => { document.title = 'Later'; });
  await expectTitle(worker, id, 'Later');
});

test('ACT-2: a page that builds on the marked title or puts it back does not get a second mark', async ({ page, site, worker }) => {
  const { popup, id } = await openPinned(page, worker, `${site}/one`, '/one');
  await popup.evaluate(() => { document.title = `(1) ${document.title}`; });
  await expectTitle(worker, id, '📌 (1) /one');
  await popup.evaluate(async () => {
    const before = document.title;
    document.title = 'New message';
    await new Promise((resolve) => setTimeout(resolve, 200));
    document.title = before;
  });
  await expectTitle(worker, id, '📌 (1) /one');
  await popup.keyboard.press('Alt+K');
  await expectTitle(worker, id, '(1) /one');
});

test('ACT-2: a page that keeps putting its own title back stays responsive', async ({ page, site, worker }) => {
  const { popup, id } = await openLinkPopup(page, worker, `${site}/one`);
  await popup.evaluate(() => {
    window.changes = 0;
    new MutationObserver(() => {
      if (document.title === 'Mine') return;
      changes++;
      document.title = 'Mine';
    }).observe(document.head, { childList: true, subtree: true });
    document.title = 'Other';
  });
  await expectTitle(worker, id, 'Mine');
  await popup.keyboard.press('Alt+K');
  await popup.waitForTimeout(1000);
  const changes = await popup.evaluate(() => changes);
  expect(changes).toBeGreaterThan(1);
  expect(changes).toBeLessThan(20);
  await popup.keyboard.press('Alt+K');
  await popup.waitForTimeout(300);
  await expectTitle(worker, id, 'Mine');
});

test('ACT-2: a page without a title gets the mark, and can still get a title of its own', async ({ page, site, worker }) => {
  const { popup, id } = await openLinkPopup(page, worker, `${site}/untitled.html`);
  await popup.keyboard.press('Alt+K');
  await expectTitle(worker, id, '📌');
  await popup.keyboard.press('Alt+K');
  await expect.poll(() => popup.evaluate(() => document.querySelectorAll('title').length)).toBe(0);
  await popup.keyboard.press('Alt+K');
  await expectTitle(worker, id, '📌');
  await popup.evaluate(() => { document.head.append(Object.assign(document.createElement('title'), { textContent: 'Late' })); });
  await expectTitle(worker, id, '📌 Late');
  await popup.keyboard.press('Alt+K');
  await expectTitle(worker, id, 'Late');
  expect(await popup.evaluate(() => document.querySelectorAll('title').length)).toBe(1);
});

test('ACT-2: the mark stays when the popup navigates, also to a page whose title comes late', async ({ page, site, worker }) => {
  const { popup, id } = await openPinned(page, worker, `${site}/one`, '/one');
  await popup.goto(`${site}/two`);
  await expectTitle(worker, id, '📌 /two');
  await popup.goto(`${site.replace('localhost', '127.0.0.1')}/slow-title`);
  await expectTitle(worker, id, '📌 Slow');
  await popup.evaluate(() => { history.pushState(null, '', '/pushed'); document.title = 'Pushed'; });
  await expectTitle(worker, id, '📌 Pushed');
  // Unpinned here, so also when the browser shows the earlier page again as it was.
  await popup.keyboard.press('Alt+K');
  await expectTitle(worker, id, 'Pushed');
  await popup.evaluate(() => { setTimeout(() => history.go(-2)); });
  await expectTitle(worker, id, '/two');
});

test('ACT-2: an image has the mark too', async ({ page, site, worker }) => {
  const { popup, id } = await openLinkPopup(page, worker, `${site}/image.svg`);
  await popup.keyboard.press('Alt+K');
  await expectTitle(worker, id, '📌');
  await popup.keyboard.press('Alt+K');
  await expect.poll(() => popup.evaluate(() => document.title)).toBe('');
});

// The PDF viewer gives the window its title itself: document.title stays empty.
test('ACT-2: the mark stays when the popup navigates to a PDF, reloads it or comes back to it', async ({ page, site, worker }) => {
  const { popup, id } = await openPinned(page, worker, `${site}/one`, '/one');
  await popup.goto(`${site}/titled.pdf`);
  await expectTitle(worker, id, '📌 My paper');
  await popup.reload();
  await popup.waitForTimeout(1000); // the viewer sets its title again after the page has loaded
  await expectTitle(worker, id, '📌 My paper');
  await popup.goto(`${site}/plain.pdf`);
  await expectTitle(worker, id, '📌 plain.pdf');
  await popup.waitForTimeout(500);
  // The mark is a change of the title too, and must not lead to another one.
  expect(await worker.evaluate(async () => {
    let changes = 0;
    chrome.tabs.onUpdated.addListener((tabId, { title }) => { if (title) changes++; });
    await new Promise((resolve) => setTimeout(resolve, 500));
    return changes;
  })).toBe(0);
  await popup.goBack();
  await popup.waitForTimeout(1000);
  await expectTitle(worker, id, '📌 My paper');
  await clickMenu(worker, 'pin', id);
  await expectTitle(worker, id, 'My paper');
});

test('ACT-2: a PDF keeps its name when it is pinned, and has its own title back after', async ({ page, site, worker }) => {
  const { id } = await openLinkPopup(page, worker, `${site}/titled.pdf`);
  await expectTitle(worker, id, 'My paper');
  for (let round = 0; round < 2; round++) {
    await clickMenu(worker, 'pin', id);
    await expectTitle(worker, id, '📌 My paper');
    await clickMenu(worker, 'pin', id);
    await expectTitle(worker, id, 'My paper');
  }
});

test('ACT-2, ACT-3: a pinned PDF comes back with the mark', async ({ page, site, worker }) => {
  const { id } = await openLinkPopup(page, worker, `${site}/titled.pdf`);
  await expectTitle(worker, id, 'My paper');
  await clickMenu(worker, 'pin', id);
  await expectTitle(worker, id, '📌 My paper');
  await worker.evaluate((windowId) => chrome.windows.remove(windowId), id);
  await expect.poll(() => popupIds(worker)).toEqual([]);
  await page.keyboard.press('Alt+Z');
  await expect.poll(() => popupIds(worker)).toHaveLength(1);
  await page.waitForTimeout(1000);
  await expectTitle(worker, (await popupIds(worker))[0], '📌 My paper');
});

test('ACT-2, ACT-1: a promoted popup has its own title back and a new popup of that tab is not pinned', async ({ page, site, worker }) => {
  const { popup } = await openPinned(page, worker, `${site}/one`, '/one');
  await popup.keyboard.press('Alt+P');
  await expect.poll(() => popups(worker)).toEqual([]);
  await expect.poll(() => popup.title()).toBe('/one');
  await popup.keyboard.press('Alt+P');
  await expect.poll(() => popupIds(worker)).toHaveLength(1);
  await popup.waitForTimeout(300);
  expect(await popup.title()).toBe('/one');
});

test('KEY-1, ACT-2: a hotkey other than search works with more text selected than a message can carry', async ({ page, site, worker }) => {
  const { popup, id } = await openLinkPopup(page, worker, `${site}/one`);
  // To select 64 MiB takes seconds of layout, so the content scripts are told that this much is selected.
  const session = await popup.context().newCDPSession(popup);
  const worlds = [];
  session.on('Runtime.executionContextCreated', ({ context }) => { if (context.name === 'Poplet') worlds.push(context.id); });
  await session.send('Runtime.enable');
  expect(worlds).toHaveLength(1);
  await session.send('Runtime.evaluate', { contextId: worlds[0], expression: "Selection.prototype.toString = () => 'x'.repeat(65 * 2 ** 20)" });
  await popup.keyboard.press('Alt+K');
  await expectTitle(worker, id, '📌 /one');
});
