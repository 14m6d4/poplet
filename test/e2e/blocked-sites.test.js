const { test, expect, windows, popups, clickMenu, useEngines, searches } = require('./fixtures.js');

const block = (worker, ...blockedSites) => worker.evaluate((sites) => chrome.storage.sync.set({ blockedSites: sites }), blockedSites);
const stored = (options) => options.evaluate(async () => (await chrome.storage.sync.get()).blockedSites);
const list = (options) => options.locator('#sites');
const field = (options) => options.getByRole('textbox', { name: 'Site' });
const message = (options) => options.locator('#site-message');

// Shift+clicks the link of links.html or frame.html, and gives what the page saw of it. The page keeps the
// browser from opening a window for the click.
async function shiftClick(link) {
  await link.evaluate(() => {
    window.seen = [];
    addEventListener('click', (event) => { seen.push(event.defaultPrevented); event.preventDefault(); });
  });
  await link.click({ modifiers: ['Shift'] });
  return link.evaluate(() => seen);
}

test('SITE-1, SET-1: the options page adds and removes blocked sites, and open tabs follow', async ({ page, options, site, worker }) => {
  await page.goto(`${site}/links.html`);
  await options.bringToFront();
  await field(options).fill('https://LocalHost:8080/page');
  await options.getByRole('button', { name: 'Add site' }).click();
  await expect(list(options)).toHaveText(/^\s*localhost\s*Remove\s*$/);
  await expect(field(options)).toHaveValue('');
  await expect(field(options)).toBeFocused();
  await field(options).fill('other.test');
  await field(options).press('Enter');
  await expect.poll(() => stored(options)).toEqual(['localhost', 'other.test']);

  await page.bringToFront();
  expect(await shiftClick(page.locator('#link'))).toEqual([false]);
  await page.waitForTimeout(500);
  expect(await popups(worker)).toEqual([]);

  await options.reload();
  await options.bringToFront();
  await expect(list(options).getByRole('listitem')).toHaveCount(2);
  await options.getByRole('button', { name: 'Remove localhost' }).press('Enter');
  await expect.poll(() => stored(options)).toEqual(['other.test']);
  await expect(options.getByRole('button', { name: 'Remove other.test' })).toBeFocused();
  await options.keyboard.press('Enter');
  await expect.poll(() => stored(options)).toEqual([]);
  await expect(field(options)).toBeFocused();

  await page.bringToFront();
  await page.locator('#link').click({ modifiers: ['Shift'] });
  await expect.poll(() => popups(worker)).toHaveLength(1);
});

test('SITE-1, SET-1: the options page says why it does not add a site', async ({ options }) => {
  await field(options).fill('two words');
  await field(options).press('Enter');
  await expect(message(options)).toHaveText('“two words” is not a hostname, such as example.com.');
  await expect(field(options)).toHaveValue('two words');
  await field(options).fill('example.com');
  await field(options).press('Enter');
  await expect(message(options)).toHaveText('example.com is blocked.');
  await field(options).fill('http://example.com/');
  await field(options).press('Enter');
  await expect(message(options)).toHaveText('example.com is already in the list.');
  expect(await stored(options)).toEqual(['example.com']);
});

test('SITE-1: a blocked site covers its subdomains, and the destination of the link does not count', async ({ page, site, worker }) => {
  await block(worker, 'localhost');
  await page.goto(`${site.replace('localhost', 'sub.localhost')}/links.html`);
  expect(await shiftClick(page.locator('#link'))).toEqual([false]);
  await page.goto(`${site.replace('localhost', '127.0.0.1')}/links.html`);
  await page.locator('#link').evaluate((link, url) => { link.href = url; }, `${site}/target`);
  await page.locator('#link').click({ modifiers: ['Shift'] });
  await expect.poll(() => popups(worker)).toMatchObject([{ url: `${site}/target` }]);
});

test('SITE-1: a window that a page of a blocked site writes itself is blocked too', async ({ context, page, site, worker }) => {
  await block(worker, 'localhost');
  await page.goto(`${site}/links.html`);
  const opened = context.waitForEvent('page');
  await page.evaluate((url) => {
    const link = Object.assign(document.createElement('a'), { id: 'link', href: url, textContent: 'Link' });
    window.open('about:blank').document.body.append(link);
  }, `${site}/target`);
  expect(await shiftClick((await opened).locator('#link'))).toEqual([false]);
  await page.waitForTimeout(500);
  expect(await popups(worker)).toEqual([]);
});

test('SITE-1: the context menu and the hotkeys still work on a blocked site', async ({ page, site, worker }) => {
  await useEngines(worker, site);
  await block(worker, 'localhost');
  await page.goto(`${site}/text.html`);
  const [source] = await windows(worker);
  await page.locator('#input').selectText();
  await page.keyboard.press('Alt+S');
  await expect.poll(() => searches(worker)).toEqual([['/first', 'words in an input']]);
  await clickMenu(worker, 'openTarget', source.id, { linkUrl: `${site}/target` });
  await expect.poll(async () => (await popups(worker)).map(({ url }) => new URL(url).pathname).sort()).toEqual(['/first', '/target']);
});

for (const [name, blocked, frame, opens] of [
  ['an iframe of another site in a blocked page', 'localhost', '#cross-origin', false],
  ['an iframe of a blocked site in another page', '127.0.0.1', '#cross-origin', false],
  ['a srcdoc iframe in a blocked page', 'localhost', '#srcdoc', false],
  ['the page around an iframe of a blocked site', '127.0.0.1', undefined, true],
]) {
  test(`SITE-1: Shift+click ${opens ? 'works' : 'does nothing'} in ${name}`, async ({ page, site, worker }) => {
    await block(worker, blocked);
    await page.goto(`${site}/links.html`);
    const link = (frame ? page.frameLocator(frame) : page).locator('#link');
    await link.waitFor();
    // Chromium drops input to a cross-origin iframe that moved within the last half second.
    await page.waitForTimeout(600);
    if (opens) await link.click({ modifiers: ['Shift'] });
    else expect(await shiftClick(link)).toEqual([false]);
    if (!opens) await page.waitForTimeout(500);
    await expect.poll(() => popups(worker)).toHaveLength(opens ? 1 : 0);
  });
}
