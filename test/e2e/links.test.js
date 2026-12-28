const { test, expect, windows, popups, popupIds, focusWindow, clickMenu, useEngines, icon } = require('./fixtures.js');

// What happens to the address of a link on its way into a popup.
const tracked = '/target?id=1&utm_source=mail&fbclid=2#part';

async function openBoth(page, worker, site) {
  const [source] = await windows(worker);
  await page.goto(`${site}/links.html`);
  await page.locator('#link').evaluate((link, url) => { link.href = url; }, tracked);
  await page.click('#link', { modifiers: ['Shift'] });
  await expect.poll(() => popups(worker)).toHaveLength(1);
  await clickMenu(worker, 'openTarget', source.id, { linkUrl: `${site}${tracked}` });
  await expect.poll(async () => (await popups(worker)).filter(({ url }) => url)).toHaveLength(2);
  return (await popups(worker)).map(({ url }) => url);
}

test('OPEN-5: a link opens as it is by default', async ({ page, site, worker }) => {
  expect(await openBoth(page, worker, site)).toEqual([`${site}${tracked}`, `${site}${tracked}`]);
});

test('OPEN-5, SET-1: with the option on, a link opens without tracking parameters, and a search keeps all of its engine', async ({ page, options, site, worker }) => {
  await options.getByLabel('Remove tracking parameters').check();
  await page.bringToFront();
  expect(await openBoth(page, worker, site)).toEqual([`${site}/target?id=1#part`, `${site}/target?id=1#part`]);
  await useEngines(worker, `${site}/engine?utm_source=poplet&from=`, ['One']);
  const [source] = await windows(worker);
  await clickMenu(worker, 'engine-0', source.id, { selectionText: 'words' });
  await expect.poll(async () => (await popups(worker)).map(({ url }) => url)).toContainEqual(expect.stringContaining('utm_source=poplet'));
});

const useIncognitoItem = (worker) => worker.evaluate(() => chrome.storage.sync.set({ incognitoItem: true }));
// The browser only lets an item be changed that is there.
const isOffered = (worker) => worker.evaluate(() => chrome.contextMenus.update('openIncognito', {}).then(() => true, () => false));

test('OPEN-6, SET-1: the option adds the item to the context menu and takes it out', async ({ options, worker }) => {
  const option = options.getByLabel('Offer an incognito popup');
  await expect(option).not.toBeChecked();
  expect(await isOffered(worker)).toBe(false);
  await option.check();
  await expect.poll(() => isOffered(worker)).toBe(true);
  await option.uncheck();
  await expect.poll(() => isOffered(worker)).toBe(false);
});

test('OPEN-6: without access to incognito nothing opens, and the toolbar icon says what to do', async ({ page, site, worker }) => {
  await page.goto(`${site}/links.html`);
  const [source] = await windows(worker);
  await clickMenu(worker, 'openIncognito', source.id, { linkUrl: `${site}/target` });
  await expect.poll(() => icon(worker)).toEqual({ badge: '!', title: expect.stringContaining('allow Poplet in incognito (InPrivate)') });
  expect(await windows(worker)).toHaveLength(1);
});

test('OPEN-6, OPEN-5, CLOSE-1: the item opens an incognito popup, which closes when the user goes back', async ({ page, options, allowIncognito, site, worker }) => {
  await allowIncognito();
  await options.evaluate(() => chrome.storage.sync.set({ stripTracking: true }));
  await page.goto(`${site}/links.html`);
  const [source] = await windows(options);
  // Allowing incognito started a new worker, which an event from the page of the extension reaches.
  const fresh = page.context().serviceWorkers().at(-1);
  await clickMenu(fresh, 'openIncognito', source.id, { linkUrl: `${site}${tracked}` });
  await expect.poll(() => popups(options)).toMatchObject([{ incognito: true, url: `${site}/target?id=1#part` }]);
  await expect.poll(() => popupIds(options)).toHaveLength(1);
  await focusWindow(fresh, source.id);
  await expect.poll(() => windows(options)).toMatchObject([{ id: source.id }]);
});

test('OPEN-6: an incognito window does not offer the item', async ({ options, allowIncognito, site }) => {
  await allowIncognito();
  await useIncognitoItem(options);
  await expect.poll(() => isOffered(options)).toBe(true);
  const fresh = options.context().serviceWorkers().at(-1);
  const { id } = await options.evaluate((url) => chrome.windows.create({ incognito: true, url }), `${site}/links.html`);
  await focusWindow(fresh, id);
  await expect.poll(() => isOffered(options)).toBe(false);
});
