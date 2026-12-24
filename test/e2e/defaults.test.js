const { test, expect, windows, popups, popupIds, focusWindow, clickMenu, openLinkPopup, newPopupId } = require('./fixtures.js');

// How the features work together with the settings nobody has changed. No test here may store one.
let normalId;

test.beforeEach(async ({ page, site, worker }) => {
  await page.goto(`${site}/source`);
  normalId = (await windows(worker))[0].id;
});

const dimming = (page) => page.locator('html > [popover]');
const maximize = (worker, id) => worker.evaluate((windowId) => chrome.windows.update(windowId, { state: 'maximized' }), id);
const tabsOf = (worker, id) => worker.evaluate(async (windowId) => (await chrome.tabs.query({ windowId })).map(({ url, active }) => ({ url, active })), id);

test('ACT-1, POS-2, ACT-4: maximizing a popup makes it a tab, saves no size and leaves no dimming behind', async ({ page, site, worker }) => {
  const { popup, id } = await openLinkPopup(page, worker, `${site}/one`);
  await expect(dimming(page)).toBeVisible();
  await maximize(worker, id);
  await expect.poll(() => popups(worker)).toEqual([]);
  await expect.poll(() => tabsOf(worker, normalId)).toEqual([{ url: `${site}/source`, active: false }, { url: `${site}/one`, active: true }]);
  await page.waitForTimeout(1000);
  for (const each of [page, popup]) await expect(dimming(each)).toHaveCount(0);
  expect(await worker.evaluate(async () => [await chrome.storage.local.get(), await chrome.storage.sync.get()])).toEqual([{}, {}]);
});

for (const [name, end] of Object.entries({
  'is promoted': (worker, id) => clickMenu(worker, 'promote', id),
  'is maximized': maximize,
  'closes by itself': (worker) => focusWindow(worker, normalId),
})) {
  test(`ACT-3, ACT-4: a reopened popup that ${name} leaves no dimming behind`, async ({ page, site, worker }) => {
    const { popup } = await openLinkPopup(page, worker, `${site}/one`);
    await popup.keyboard.down('Escape');
    await expect.poll(() => popups(worker)).toEqual([]);
    await expect(dimming(page)).toHaveCount(0);
    const before = await popupIds(worker);
    await page.keyboard.press('Alt+Z');
    const id = await newPopupId(worker, before);
    await expect(dimming(page)).toBeVisible();
    await end(worker, id);
    await expect.poll(() => popups(worker)).toEqual([]);
    await page.waitForTimeout(1000);
    await expect(dimming(page)).toHaveCount(0);
  });
}

test('ACT-1, ACT-2, ACT-4: a popup that is promoted while a pinned one it opened stays open is not dimmed', async ({ page, site, worker }) => {
  const { popup, id } = await openLinkPopup(page, worker, `${site}/one`);
  const { popup: child, id: childId } = await openLinkPopup(popup, worker, `${site}/two`);
  await expect(dimming(popup)).toBeVisible();
  await child.keyboard.press('Alt+K');
  await expect(child).toHaveTitle('📌 /two');
  await clickMenu(worker, 'promote', id);
  await expect.poll(() => tabsOf(worker, normalId)).toHaveLength(2);
  await focusWindow(worker, normalId);
  await expect(dimming(popup)).toHaveCount(0);
  expect(await popupIds(worker)).toEqual([childId]);
});
