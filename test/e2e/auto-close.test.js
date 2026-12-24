const { test, expect, windows, popups, popupIds, focusWindow, ready, openLinkPopup } = require('./fixtures.js');

let normalId;

test.beforeEach(async ({ page, site, worker }) => {
  await page.goto(`${site}/source`);
  normalId = (await windows(worker))[0].id;
});

test('CLOSE-1: going back to a normal window closes every link popup', async ({ page, site, worker }) => {
  await openLinkPopup(page, worker, `${site}/one`);
  await openLinkPopup(page, worker, `${site}/two`);
  await focusWindow(worker, normalId);
  await expect.poll(() => popups(worker)).toEqual([]);
  expect(await windows(worker)).toHaveLength(1);
});

test('CLOSE-1: a popup closes after the service worker was stopped', async ({ page, site, worker, options, stopWorker }) => {
  await page.bringToFront();
  await openLinkPopup(page, worker, `${site}/one`);
  await stopWorker();
  await options.evaluate(() => chrome.runtime.sendMessage({})); // starts it again
  await focusWindow(worker, normalId);
  await expect.poll(() => popups(worker)).toEqual([]);
});

test('CLOSE-1: focus on another popup, or on no window, closes nothing', async ({ page, site, worker }) => {
  await openLinkPopup(page, worker, `${site}/one`);
  const { id } = await openLinkPopup(page, worker, `${site}/two`);
  await focusWindow(worker, id);
  await worker.evaluate(() => chrome.windows.onFocusChanged.dispatch(chrome.windows.WINDOW_ID_NONE));
  await page.waitForTimeout(300);
  expect(await popups(worker)).toHaveLength(2);
});

test('CLOSE-1: a minimized popup stays open', async ({ page, site, worker }) => {
  const { id } = await openLinkPopup(page, worker, `${site}/one`);
  await openLinkPopup(page, worker, `${site}/two`);
  await worker.evaluate((windowId) => chrome.windows.update(windowId, { state: 'minimized' }), id);
  await focusWindow(worker, normalId);
  await expect.poll(() => popups(worker)).toMatchObject([{ id }]);
  await page.waitForTimeout(300);
  expect(await popups(worker)).toHaveLength(1);
});

test('CLOSE-1: auto-close can be turned off', async ({ page, site, worker, options }) => {
  await options.getByLabel('Close link popups').uncheck();
  await page.bringToFront();
  await openLinkPopup(page, worker, `${site}/one`);
  await focusWindow(worker, normalId);
  await page.waitForTimeout(300);
  expect(await popups(worker)).toHaveLength(1);
});

test('CLOSE-1, CLOSE-3, OPEN-3: going back closes a link popup and leaves a page popup open', async ({ context, page, site, worker }) => {
  const source = await context.newPage(); // keeps the source window open
  await source.goto(`${site}/source`);
  await page.bringToFront();
  await page.keyboard.press('Alt+P');
  await expect.poll(() => popupIds(worker)).toHaveLength(1);
  const [pageId] = await popupIds(worker);
  await ready(source);
  await openLinkPopup(source, worker, `${site}/one`);
  await focusWindow(worker, normalId);
  await expect.poll(() => popupIds(worker)).toEqual([pageId]);
  await page.waitForTimeout(300);
  expect(await popups(worker)).toMatchObject([{ id: pageId, url: `${site}/source` }]);
});

test('CLOSE-1, ACT-1: a promoted link popup stays open as a tab when its window gets focus, and the others close', async ({ page, site, worker }) => {
  await openLinkPopup(page, worker, `${site}/one`);
  const { popup } = await openLinkPopup(page, worker, `${site}/two`);
  await popup.keyboard.press('Alt+P');
  await expect.poll(() => popupIds(worker)).toHaveLength(1);
  await focusWindow(worker, normalId);
  await expect.poll(() => popups(worker)).toEqual([]);
  expect(await worker.evaluate(async () => (await chrome.tabs.query({})).map(({ url }) => url))).toEqual([`${site}/source`, `${site}/two`]);
});

for (const kept of [true, false]) {
  test(`CLOSE-1: a popup that is playing audio ${kept ? 'stays open' : 'closes when that option is off'}`, async ({ page, site, worker, options }) => {
    if (!kept) await options.getByLabel('playing audio').uncheck();
    await page.bringToFront();
    const { popup, id } = await openLinkPopup(page, worker, `${site}/one`);
    await popup.evaluate(() => document.body.addEventListener('click', () => {
      const audio = new AudioContext();
      const tone = audio.createOscillator();
      tone.connect(audio.destination);
      tone.start();
    }));
    await popup.click('h1');
    await expect.poll(() => worker.evaluate(async (windowId) => (await chrome.tabs.query({ windowId }))[0].audible, id)).toBe(true);
    await focusWindow(worker, normalId);
    if (kept) await page.waitForTimeout(300);
    await expect.poll(() => popups(worker)).toHaveLength(kept ? 1 : 0);
  });
}

test('CLOSE-1: a focus event that arrives while a popup is opening does not close it', async ({ page, site, worker }) => {
  await worker.evaluate(async ([windowId, url]) => {
    const [tab] = await chrome.tabs.query({ active: true, windowId });
    chrome.runtime.onMessage.dispatch({ type: 'open', url }, { tab });
    chrome.windows.onFocusChanged.dispatch(windowId);
  }, [normalId, `${site}/one`]);
  await expect.poll(() => popups(worker)).toHaveLength(1);
  await page.waitForTimeout(300);
  expect(await popups(worker)).toHaveLength(1);
});

test('CLOSE-4: a foreign popup is not closed, moved or resized', async ({ page, site, worker }) => {
  await page.evaluate((url) => { window.open(url, '', 'width=400,height=300,left=50,top=60'); }, `${site}/sign-in`);
  await expect.poll(() => popups(worker)).toMatchObject([{ url: `${site}/sign-in` }]);
  const [foreign] = await popups(worker);
  const { id } = await openLinkPopup(page, worker, `${site}/one`);
  await focusWindow(worker, foreign.id);
  await focusWindow(worker, normalId);
  await expect.poll(async () => (await popups(worker)).map((popup) => popup.id)).not.toContain(id);
  await page.waitForTimeout(300);
  expect(await popups(worker)).toEqual([foreign]);
});
