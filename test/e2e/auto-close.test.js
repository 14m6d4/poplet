const { test, expect, windows, popups, focusWindow, openLinkPopup } = require('./fixtures.js');

let normalId;

test.beforeEach(async ({ page, site, worker }) => {
  await page.goto(`${site}/links.html`);
  normalId = (await windows(worker))[0].id;
});

// Opens a link popup, waits until Poplet has it on record and gives its page and window id.
async function open(page, worker, url) {
  const before = (await popups(worker)).map(({ id }) => id);
  const popup = await openLinkPopup(page, url);
  const { id } = (await popups(worker)).find((window) => !before.includes(window.id));
  await expect.poll(() => worker.evaluate(async (key) => key in (await chrome.storage.session.get('popups')).popups, id)).toBe(true);
  return { popup, id };
}

test('CLOSE-1: going back to a normal window closes every link popup', async ({ page, site, worker }) => {
  await open(page, worker, `${site}/one`);
  await open(page, worker, `${site}/two`);
  await focusWindow(worker, normalId);
  await expect.poll(() => popups(worker)).toEqual([]);
  expect(await windows(worker)).toHaveLength(1);
});

test('CLOSE-1: a popup closes after the service worker was stopped', async ({ page, site, worker, options, stopWorker }) => {
  await page.bringToFront();
  await open(page, worker, `${site}/one`);
  await stopWorker();
  await options.evaluate(() => chrome.runtime.sendMessage({})); // starts it again
  await focusWindow(worker, normalId);
  await expect.poll(() => popups(worker)).toEqual([]);
});

test('CLOSE-1: focus on another popup, or on no window, closes nothing', async ({ page, site, worker }) => {
  await open(page, worker, `${site}/one`);
  const { id } = await open(page, worker, `${site}/two`);
  await focusWindow(worker, id);
  await worker.evaluate(() => chrome.windows.onFocusChanged.dispatch(chrome.windows.WINDOW_ID_NONE));
  await page.waitForTimeout(300);
  expect(await popups(worker)).toHaveLength(2);
});

test('CLOSE-1: a minimized popup stays open', async ({ page, site, worker }) => {
  const { id } = await open(page, worker, `${site}/one`);
  await open(page, worker, `${site}/two`);
  await worker.evaluate((windowId) => chrome.windows.update(windowId, { state: 'minimized' }), id);
  await focusWindow(worker, normalId);
  await expect.poll(() => popups(worker)).toMatchObject([{ id }]);
  await page.waitForTimeout(300);
  expect(await popups(worker)).toHaveLength(1);
});

test('CLOSE-1: auto-close can be turned off', async ({ page, site, worker, options }) => {
  await options.getByLabel('Close link popups').uncheck();
  await page.bringToFront();
  await open(page, worker, `${site}/one`);
  await focusWindow(worker, normalId);
  await page.waitForTimeout(300);
  expect(await popups(worker)).toHaveLength(1);
});

for (const kept of [true, false]) {
  test(`CLOSE-1: a popup that is playing audio ${kept ? 'stays open' : 'closes when that option is off'}`, async ({ page, site, worker, options }) => {
    if (!kept) await options.getByLabel('playing audio').uncheck();
    await page.bringToFront();
    const { popup, id } = await open(page, worker, `${site}/one`);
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
  const { id } = await open(page, worker, `${site}/one`);
  await focusWindow(worker, foreign.id);
  await focusWindow(worker, normalId);
  await expect.poll(async () => (await popups(worker)).map((popup) => popup.id)).not.toContain(id);
  await page.waitForTimeout(300);
  expect(await popups(worker)).toEqual([foreign]);
});
