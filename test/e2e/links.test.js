const { test, expect, windows, popups, clickMenu, useEngines } = require('./fixtures.js');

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
