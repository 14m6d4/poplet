const { test, expect, windows, popups, focusWindow, openLinkPopup, popupIds } = require('./fixtures.js');

let normalId;

test.beforeEach(async ({ page, site, worker }) => {
  await page.goto(`${site}/links.html`);
  normalId = (await windows(worker))[0].id;
});

// Reports focus on the normal window as soon as a tab is created, as Edge does (PRD, "Verified on Edge").
function focusNormalWithNextTab(worker) {
  return worker.evaluate((windowId) => {
    chrome.tabs.onCreated.addListener(function listener() {
      chrome.tabs.onCreated.removeListener(listener);
      chrome.windows.onFocusChanged.dispatch(windowId);
    });
  }, normalId);
}

function tabsOf(worker, windowId) {
  return worker.evaluate(async (id) => (await chrome.tabs.query({ windowId: id })).map(({ url, pendingUrl, active }) => ({ url: pendingUrl || url, active })), windowId);
}

test('OPEN-4: a tab that a popup opens by script becomes a link popup, and the first one stays', async ({ page, site, worker }) => {
  const { popup, id } = await openLinkPopup(page, worker, `${site}/one`);
  await focusNormalWithNextTab(worker);
  await popup.evaluate(() => { window.child = window.open('/two'); });
  await expect.poll(async () => (await popups(worker)).map(({ url }) => url)).toEqual([`${site}/one`, `${site}/two`]);
  await expect.poll(() => popupIds(worker)).toHaveLength(2);
  await page.waitForTimeout(300);
  expect(await popupIds(worker)).toContain(id);
  expect(await popup.evaluate(() => child.location.pathname)).toBe('/two');
  expect(await tabsOf(worker, normalId)).toHaveLength(1);

  await focusWindow(worker, normalId);
  await expect.poll(() => popups(worker)).toEqual([]);
});

test('OPEN-4: the normal window keeps showing the tab it showed', async ({ context, page, site, worker }) => {
  await (await context.newPage()).goto(`${site}/other`);
  await context.newPage();
  await page.bringToFront();
  const { popup } = await openLinkPopup(page, worker, `${site}/one`);
  await popup.evaluate(() => { window.open('/two'); });
  await expect.poll(() => popupIds(worker)).toHaveLength(2);
  expect((await tabsOf(worker, normalId)).map(({ active }) => active)).toEqual([true, false, false]);
});

for (const [name, click] of Object.entries({
  'middle click': { button: 'middle' },
  'Ctrl+click': { modifiers: ['Control'] },
})) {
  test(`OPEN-4: ${name} in a popup opens a tab in the normal window and closes nothing`, async ({ page, site, worker }) => {
    const { popup } = await openLinkPopup(page, worker, `${site}/links.html`);
    await focusNormalWithNextTab(worker);
    await popup.click('#link', click);
    await expect.poll(() => tabsOf(worker, normalId)).toMatchObject([{}, { url: `${site}/target`, active: false }]);
    await page.waitForTimeout(300);
    expect(await popups(worker)).toMatchObject([{ url: `${site}/links.html` }]);
  });
}

test('OPEN-4: a tab opened from a normal window stays a tab, and does not hold back auto-close', async ({ page, site, worker }) => {
  await openLinkPopup(page, worker, `${site}/one`);
  await focusNormalWithNextTab(worker);
  await page.evaluate(() => { window.open('/two'); });
  await expect.poll(() => popups(worker)).toEqual([]);
  expect(await tabsOf(worker, normalId)).toHaveLength(2);
});

test('OPEN-4, CLOSE-1: only the first focus within a second of the new tab is not the user going back', async ({ page, site, worker }) => {
  const { popup } = await openLinkPopup(page, worker, `${site}/links.html`);
  await focusNormalWithNextTab(worker);
  await popup.click('#link', { button: 'middle' });
  await expect.poll(() => tabsOf(worker, normalId)).toHaveLength(2);
  await focusWindow(worker, normalId);
  await expect.poll(() => popups(worker)).toEqual([]);

  const { popup: next } = await openLinkPopup(page, worker, `${site}/links.html`);
  await next.click('#link', { button: 'middle' });
  await page.waitForTimeout(1100);
  await focusWindow(worker, normalId);
  await expect.poll(() => popups(worker)).toEqual([]);
});

test('OPEN-4, CLOSE-4: a foreign popup, and what it opens, is left alone', async ({ context, page, site, worker }) => {
  const { popup } = await openLinkPopup(page, worker, `${site}/one`);
  const opened = context.waitForEvent('page');
  await popup.evaluate(() => { window.open('/sign-in', '', 'width=400,height=300,left=50,top=60'); });
  const foreign = await opened;
  await foreign.evaluate(() => { window.open('/help'); });
  await expect.poll(() => tabsOf(worker, normalId)).toMatchObject([{}, { url: `${site}/help` }]);
  await page.waitForTimeout(300);
  expect(await popupIds(worker)).toHaveLength(1);
  expect(await popups(worker)).toHaveLength(2);
});

test('OPEN-4: a trigger in a popup opens another popup, with the first one as its source window', async ({ page, site, worker, options }) => {
  await options.getByRole('combobox', { name: 'Modifier' }).selectOption('Ctrl');
  await page.bringToFront();
  const opened = page.context().waitForEvent('page');
  await page.click('#link', { modifiers: ['Control'] });
  const popup = await opened;
  await expect.poll(() => popupIds(worker)).toHaveLength(1);
  const [id] = await popupIds(worker);
  await popup.goto(`${site}/links.html`);
  await popup.click('#link', { modifiers: ['Control'] });
  await expect.poll(async () => (await popups(worker)).map(({ url }) => url)).toEqual([`${site}/links.html`, `${site}/target`]);
  await expect.poll(() => worker.evaluate(async () => Object.values((await chrome.storage.session.get('popups')).popups).map((popup) => popup.sourceWindowId))).toEqual([normalId, id]);
});
