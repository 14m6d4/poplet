const { test, expect, windows, popups, popupIds, focusWindow, ready, openLinkPopup } = require('./fixtures.js');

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
