const { test, expect, popups, popupIds, openLinkPopup } = require('./fixtures.js');

test.beforeEach(({ page, site }) => page.goto(`${site}/links.html`));

const NOTE = 'This link opened no page';

// Opens a popup for the path, and gives its Playwright page and the file it downloads.
const ways = {
  'Shift+click': async (page, worker, url) => {
    const opened = page.context().waitForEvent('page');
    await page.evaluate((href) => document.body.prepend(Object.assign(document.createElement('a'), { id: 'file', href, textContent: 'File' })), url);
    await page.click('#file', { modifiers: ['Shift'] });
    return opened;
  },
  'a script in a popup': async (page, worker, url) => {
    const { popup } = await openLinkPopup(page, worker, new URL('/one', url).href);
    const opened = page.context().waitForEvent('page');
    await popup.evaluate((href) => { window.open(href); }, url);
    return opened;
  },
};

// Not a fast file opened by a script: the address of its tab can be gone before it can be read, and then the tab
// looks like one that the page left empty to write in.
for (const [way, open] of Object.entries(ways)) {
  for (const path of way === 'Shift+click' ? ['/file', '/slow-file'] : ['/slow-file']) {
    test(`OPEN-1, CLOSE-2: ${path} opened with ${way} gives a popup that says there is no page, and Esc closes it`, async ({ page, site, worker }) => {
      const popup = await open(page, worker, site + path);
      const errors = [];
      popup.on('pageerror', (error) => errors.push(error.message));
      await expect(popup.getByText(NOTE)).toBeVisible();
      await expect.poll(() => popup.evaluate(() => Boolean(globalThis.Poplet?.pageState?.settings && globalThis.Poplet?.pageState?.inPopup))).toBe(true);
      const before = await popups(worker);
      await popup.keyboard.press('Escape').catch(() => {}); // the page can be gone before the key is up
      await expect.poll(async () => (await popups(worker)).length).toBe(before.length - 1);
      expect(errors).toEqual([]);
      expect((await popups(worker)).map(({ url }) => url)).not.toContainEqual(expect.stringContaining('chrome-extension:'));
    });
  }
}

test('OPEN-1: a page that is slow to come is left alone', async ({ page, site, worker }) => {
  const { popup } = await openLinkPopup(page, worker, `${site}/slow-page`);
  await page.waitForTimeout(500);
  await expect(popup).toHaveURL(`${site}/slow-page`);
});

test('ACT-3: the popup of a download is not reopened', async ({ page, site, worker }) => {
  const popup = await ways['Shift+click'](page, worker, `${site}/file`);
  await expect(popup.getByText(NOTE)).toBeVisible();
  const [id] = await popupIds(worker);
  await worker.evaluate((windowId) => chrome.windows.remove(windowId), id);
  await expect.poll(() => popupIds(worker)).toEqual([]);
  expect(await worker.evaluate(async () => (await chrome.storage.session.get({ closedPopups: [] })).closedPopups)).toEqual([]);
});
