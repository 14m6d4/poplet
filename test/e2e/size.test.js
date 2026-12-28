const { test, expect, windows, popups, workArea, clickMenu, popupIds } = require('./fixtures.js');

test.beforeEach(async ({ page, site, worker }) => {
  await page.goto(`${site}/links.html`);
});

// Opens one more popup from the page and returns it.
async function open(page, worker) {
  const before = (await popups(worker)).map((popup) => popup.id);
  const opened = async () => (await popups(worker)).filter((popup) => !before.includes(popup.id));
  await page.click('#link', { modifiers: ['Shift'] });
  await expect.poll(opened).toHaveLength(1);
  return (await opened())[0];
}

// Stands for the user: the browser reports this change like any other.
function change(worker, { id }, update) {
  return worker.evaluate(([id, update]) => chrome.windows.update(id, update), [id, update]);
}

const siteSizes = (worker) => worker.evaluate(async () => (await chrome.storage.local.get()).siteSizes ?? {});
const synced = (worker) => worker.evaluate(() => chrome.storage.sync.get());
const otherHost = (site) => site.replace('localhost', '127.0.0.1');

test('POS-2: a resized popup comes back at that size for the same site only', async ({ page, site, worker }) => {
  const popup = await open(page, worker);
  expect(popup).toMatchObject({ width: 1200, height: 900 });
  await change(worker, popup, { width: 700, height: 500 });
  await expect.poll(() => siteSizes(worker)).toEqual({ localhost: { width: 700, height: 500 } });
  expect(await open(page, worker)).toMatchObject({ width: 700, height: 500 });

  await page.goto(`${otherHost(site)}/links.html`);
  expect(await open(page, worker)).toMatchObject({ width: 1200, height: 900 });
  expect(await synced(worker)).toEqual({});
});

test('POS-2: a link opens at the default size when the name of its site is one every object has', async ({ page, worker }) => {
  await page.evaluate(() => { document.querySelector('a').href = 'http://constructor/'; });
  await page.click('a', { modifiers: ['Shift'] });
  await expect.poll(() => popups(worker)).toMatchObject([{ width: 1200, height: 900 }]);
});

test('POS-2: a resize counts for the site the popup shows by then, and a move does not count', async ({ page, site, worker }) => {
  const popup = await open(page, worker);
  const show = async (url) => {
    await worker.evaluate(async ([windowId, url]) => {
      const [tab] = await chrome.tabs.query({ windowId });
      await chrome.tabs.update(tab.id, { url });
    }, [popup.id, url]);
    await expect.poll(() => worker.evaluate(async (windowId) => (await chrome.tabs.query({ windowId, status: 'complete' }))[0]?.url, popup.id)).toBe(url);
  };
  await show(`${otherHost(site)}/target`);
  await change(worker, popup, { width: 700, height: 500 });
  await expect.poll(() => siteSizes(worker)).toEqual({ '127.0.0.1': { width: 700, height: 500 } });

  await show(`${site}/target`);
  await change(worker, popup, { left: 40, top: 40 });
  await page.waitForTimeout(1000);
  expect(await siteSizes(worker)).toEqual({ '127.0.0.1': { width: 700, height: 500 } });
});

test('POS-2: a resize after the service worker was stopped is still saved', async ({ page, options, stopWorker }) => {
  // The options page stands in for the worker, so that only the resize itself starts it again.
  await page.bringToFront();
  const popup = await open(page, options);
  await stopWorker();
  await change(options, popup, { width: 700, height: 500 });
  await expect.poll(() => siteSizes(options)).toEqual({ localhost: { width: 700, height: 500 } });
  await stopWorker();
  await page.bringToFront();
  expect(await open(page, options)).toMatchObject({ width: 700, height: 500 });
});

test('POS-2: with one size, a resize replaces the default size', async ({ page, options, site, worker }) => {
  await options.getByLabel('Remember size').selectOption('One size');
  await page.bringToFront();
  await expect.poll(() => synced(worker)).toEqual({ rememberSize: 'one' });
  await change(worker, await open(page, worker), { width: 700, height: 500 });
  await expect(options.getByLabel('Default width')).toHaveValue('700');
  await expect(options.getByLabel('Default height')).toHaveValue('500');
  await page.goto(`${otherHost(site)}/links.html`);
  expect(await open(page, worker)).toMatchObject({ width: 700, height: 500 });
  expect(await siteSizes(worker)).toEqual({});
});

test('POS-2: with remembering off, a resize saves nothing and a saved size is not used', async ({ page, options, worker }) => {
  const popup = await open(page, worker);
  await change(worker, popup, { width: 700, height: 500 });
  await expect.poll(() => siteSizes(worker)).toEqual({ localhost: { width: 700, height: 500 } });
  await options.getByLabel('Remember size').selectOption('Off');
  await page.bringToFront();
  await expect.poll(() => synced(worker)).toEqual({ rememberSize: 'off' });
  await change(worker, popup, { width: 600, height: 400 });
  await page.waitForTimeout(1000);
  expect(await siteSizes(worker)).toEqual({ localhost: { width: 700, height: 500 } });
  expect(await synced(worker)).toEqual({ rememberSize: 'off' });
  expect(await open(page, worker)).toMatchObject({ width: 1200, height: 900 });
});

test('POS-2: opening, maximizing, minimizing and snapping to the full height save nothing', async ({ page, worker }) => {
  // Maximizing would turn the popup into a tab.
  await worker.evaluate(() => chrome.storage.sync.set({ promoteOnMaximize: false }));
  const popup = await open(page, worker);
  const { left, top, height: full } = await workArea(worker);
  for (const update of [
    { state: 'maximized' }, { state: 'normal' }, { state: 'minimized' }, { state: 'normal' },
    { left, top, width: 960, height: full }, { left: 100, top: 100, width: 1200, height: 900 },
  ]) {
    await change(worker, popup, update);
    await page.waitForTimeout(700);
    expect(await siteSizes(worker), JSON.stringify(update)).toEqual({});
  }
  // A drag that passes other sizes on its way to the full height.
  for (const missing of [160, 120, 80, 40, 0]) await change(worker, popup, { top, height: full - missing });
  await page.waitForTimeout(1000);
  expect(await siteSizes(worker)).toEqual({});
});

test('POS-2, OPEN-3, ACT-1: a page popup keeps its size for the site, and promoting by maximizing does not change it', async ({ context, page, worker }) => {
  await context.newPage(); // keeps the source window open
  await page.bringToFront();
  await page.keyboard.press('Alt+P');
  await expect.poll(() => popups(worker)).toMatchObject([{ width: 1200, height: 900 }]);
  await change(worker, (await popups(worker))[0], { width: 700, height: 500 });
  await expect.poll(() => siteSizes(worker)).toEqual({ localhost: { width: 700, height: 500 } });

  await change(worker, (await popups(worker))[0], { state: 'maximized' });
  await expect.poll(() => popups(worker)).toEqual([]);
  await page.waitForTimeout(1000);
  expect(await siteSizes(worker)).toEqual({ localhost: { width: 700, height: 500 } });
  await page.keyboard.press('Alt+P');
  await expect.poll(() => popups(worker)).toMatchObject([{ width: 700, height: 500 }]);
});

test('CLOSE-4: the size of a foreign popup is not remembered', async ({ page, site, worker }) => {
  const foreign = await worker.evaluate((url) => chrome.windows.create({ url, type: 'popup', width: 500, height: 500 }), `${site}/target`);
  await change(worker, foreign, { width: 700, height: 400 });
  await page.waitForTimeout(1000);
  expect(await siteSizes(worker)).toEqual({});
});

const saveSize = (worker, sizes) => worker.evaluate((siteSizes) => chrome.storage.local.set({ siteSizes }), sizes);
const recorded = (worker, { id }) => expect.poll(() => popupIds(worker)).toContain(id);

test('ACT-5: the presets of the context menu give a popup its size, inside the work area', async ({ page, worker }) => {
  const area = await workArea(worker);
  const popup = await open(page, worker);
  await recorded(worker, popup);
  await change(worker, popup, { left: area.left + area.width - 1200, top: area.top + 180 });
  await clickMenu(worker, 'size-half', popup.id);
  const half = Math.floor(area.width / 2);
  await expect.poll(() => popups(worker)).toMatchObject([{ left: area.left + area.width - half, top: area.top, width: half, height: area.height }]);
  await clickMenu(worker, 'size-mobile', popup.id);
  await expect.poll(() => popups(worker)).toMatchObject([{ left: area.left + area.width - half, top: area.top, width: 390, height: 844 }]);
  await clickMenu(worker, 'size-default', popup.id);
  await expect.poll(() => popups(worker)).toMatchObject([{ left: area.left + area.width - 1200, top: area.top, width: 1200, height: 900 }]);
});

test('ACT-5, POS-2: per site, mobile is remembered, half screen is not and default forgets the size of the site', async ({ page, worker }) => {
  await saveSize(worker, { 'other.test': { width: 500, height: 500 } });
  const popup = await open(page, worker);
  await recorded(worker, popup);
  await clickMenu(worker, 'size-mobile', popup.id);
  const both = { 'other.test': { width: 500, height: 500 }, localhost: { width: 390, height: 844 } };
  await expect.poll(() => siteSizes(worker)).toEqual(both);
  await clickMenu(worker, 'size-half', popup.id);
  await page.waitForTimeout(1000);
  expect(await siteSizes(worker)).toEqual(both);
  await clickMenu(worker, 'size-default', popup.id);
  await expect.poll(() => popups(worker)).toMatchObject([{ width: 1200, height: 900 }]);
  await page.waitForTimeout(1000);
  expect(await siteSizes(worker)).toEqual({ 'other.test': { width: 500, height: 500 } });
});

test('ACT-5, POS-2: with one size, a preset leaves the default size alone, and a resize by hand after it does not', async ({ page, worker }) => {
  await worker.evaluate(() => chrome.storage.sync.set({ rememberSize: 'one' }));
  const popup = await open(page, worker);
  await recorded(worker, popup);
  for (const preset of ['mobile', 'half', 'default', 'mobile']) {
    await clickMenu(worker, `size-${preset}`, popup.id);
    await page.waitForTimeout(700);
    expect(await synced(worker), preset).toEqual({ rememberSize: 'one' });
  }
  expect(await siteSizes(worker)).toEqual({});
  await change(worker, popup, { width: 700, height: 500 });
  await expect.poll(() => synced(worker)).toEqual({ rememberSize: 'one', defaultWidth: 700, defaultHeight: 500 });
});

test('ACT-5, CLOSE-4: a preset does nothing to a foreign popup', async ({ site, worker }) => {
  const foreign = await worker.evaluate((url) => chrome.windows.create({ url, type: 'popup', width: 500, height: 500 }), `${site}/target`);
  await clickMenu(worker, 'size-mobile', foreign.id);
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(await popups(worker)).toMatchObject([{ width: 500, height: 500 }]);
});

test('POS-2: per-site sizes are not saved from incognito', async ({ clickInIncognito, options }) => {
  await clickInIncognito();
  await expect.poll(() => popups(options)).toMatchObject([{ incognito: true, width: 1200 }]);
  await change(options, (await popups(options))[0], { width: 700, height: 500 });
  await expect.poll(() => popups(options)).toMatchObject([{ width: 700, height: 500 }]);
  await options.waitForTimeout(1000);
  expect(await siteSizes(options)).toEqual({});
});

test('POS-2: one button on the options page clears the per-site sizes', async ({ page, options, worker }) => {
  await page.bringToFront();
  await change(worker, await open(page, worker), { width: 700, height: 500 });
  await expect.poll(() => siteSizes(worker)).toEqual({ localhost: { width: 700, height: 500 } });
  await options.getByRole('button', { name: 'Clear remembered sizes' }).click();
  await expect(options.locator('#sizes-cleared')).toHaveText('Remembered sizes cleared.');
  await page.bringToFront();
  expect(await open(page, worker)).toMatchObject({ width: 1200, height: 900 });
});
