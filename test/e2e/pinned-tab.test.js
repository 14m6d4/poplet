const { test, expect, windows, popups, ready, pointOn } = require('./fixtures.js');

// links.html in a tab of localhost, where 127.0.0.1 is another site.
let outside;

test.beforeEach(async ({ page, site }) => {
  outside = site.replace('localhost', '127.0.0.1');
  await page.goto(`${site}/links.html`);
});

const turnOn = (worker) => worker.evaluate(() => chrome.storage.sync.set({ pinnedTabLinks: true }));
const pin = (worker, pinned = true) => worker.evaluate(async (pinned) => {
  const [tab] = await chrome.tabs.query({ windowType: 'normal', active: true });
  await chrome.tabs.update(tab.id, { pinned });
}, pinned);

async function pinnedPage(page, worker) {
  await turnOn(worker);
  await pin(worker);
  await ready(page, { isPinnedTab: true });
}

// Puts a link to the other site at the top of the page, with this in it.
const addLink = (page, { html = 'Out', path = '/target', ...attributes } = {}) => page.evaluate(([href, inner, rest]) => {
  const link = Object.assign(document.createElement('a'), { id: 'out', href, innerHTML: inner });
  for (const [name, value] of Object.entries(rest)) link.setAttribute(name, value);
  document.body.prepend(link);
}, [`${outside}${path}`, html, attributes]);

for (const [name, attributes] of [['a link', {}], ['a link that asks for a new tab', { target: '_blank' }]]) {
  test(`OPEN-7: in a pinned tab, a click on ${name} to another site opens a popup and nothing else`, async ({ page, site, worker }) => {
    await pinnedPage(page, worker);
    await addLink(page, attributes);
    await page.click('#out');
    await expect.poll(() => popups(worker)).toMatchObject([{ url: `${outside}/target` }]);
    expect(await windows(worker)).toHaveLength(2);
    expect(page.url()).toBe(`${site}/links.html`);
    expect(await page.evaluate(() => clicks)).toEqual([]);
  });
}

test('OPEN-7: Enter on the link counts as a click', async ({ page, worker }) => {
  await pinnedPage(page, worker);
  await addLink(page);
  await page.locator('#out').press('Enter');
  await expect.poll(() => popups(worker)).toMatchObject([{ url: `${outside}/target` }]);
});

test('OPEN-7: a link to the site of the page stays in the pinned tab', async ({ page, site, worker }) => {
  await pinnedPage(page, worker);
  await page.click('#link');
  await page.waitForURL(`${site}/target`);
  // The next page in the tab is told as well.
  await ready(page, { isPinnedTab: true });
  await addLink(page);
  await page.click('#out');
  await expect.poll(() => popups(worker)).toHaveLength(1);
});

test('OPEN-7: what is not simply following a link is left to the page', async ({ page, worker }) => {
  await pinnedPage(page, worker);
  await page.evaluate(() => addEventListener('click', (event) => event.preventDefault()));
  const leftAlone = async (selector, options) => {
    await page.click(selector, options);
    await page.waitForTimeout(300);
    expect(await popups(worker), selector).toEqual([]);
    await page.evaluate(() => document.getElementById('out')?.remove());
  };
  await addLink(page, { download: '' });
  await leftAlone('#out');
  await addLink(page, { contenteditable: 'true' });
  await leftAlone('#out');
  await addLink(page, { html: 'Out <button id="save"><b>Save</b></button>' });
  await leftAlone('#save b');
  await addLink(page);
  await leftAlone('#out', { modifiers: ['Alt'] });
  await page.evaluate((src) => { document.getElementById('image').src = src; }, `${outside}/image.svg`);
  await leftAlone('#image');
  expect(await page.evaluate(() => clicks)).toHaveLength(5);
});

test('OPEN-7: an iframe follows a link to its own site, and to that of the page around it', async ({ page, worker }) => {
  await pinnedPage(page, worker);
  const frame = page.frameLocator('#cross-origin');
  for (const host of ['127.0.0.1', 'localhost']) {
    await frame.locator('#link').evaluate((link, name) => { link.hostname = name; link.hash = name; }, host);
    await frame.locator('#link').evaluate(() => addEventListener('click', (event) => event.preventDefault()));
    const { x, y } = await pointOn(frame.locator('#link'));
    await page.mouse.click(x, y);
    await page.waitForTimeout(300);
    expect(await popups(worker), host).toEqual([]);
  }
  await frame.locator('#link').evaluate((link) => { link.hostname = 'third.localhost'; });
  const { x, y } = await pointOn(frame.locator('#link'));
  await page.mouse.click(x, y);
  await expect.poll(() => popups(worker)).toHaveLength(1);
});

test('OPEN-7, SET-1: the option is off by default, and it and the pin count in a page that is already open', async ({ page, options, worker }) => {
  await page.bringToFront();
  await pin(worker);
  await addLink(page);
  await page.evaluate(() => { window.block = (event) => event.preventDefault(); addEventListener('click', block); });
  const opensNothing = async () => {
    await page.click('#out');
    await page.waitForTimeout(500);
    expect(await popups(worker)).toEqual([]);
  };
  await opensNothing();
  const option = options.getByLabel('Click a link to another site in a pinned tab');
  await expect(option).not.toBeChecked();
  await option.evaluate((input) => input.click());
  await ready(page, { isPinnedTab: true });
  await pin(worker, false);
  await page.waitForTimeout(300);
  await opensNothing();
  await pin(worker);
  await ready(page, { isPinnedTab: true });
  await page.click('#out');
  await expect.poll(() => popups(worker)).toHaveLength(1);
});

test('OPEN-7, SITE-1: nothing opens on a blocked site', async ({ page, worker }) => {
  await worker.evaluate(() => chrome.storage.sync.set({ blockedSites: ['localhost'] }));
  await pinnedPage(page, worker);
  await addLink(page);
  await page.click('#out');
  await page.waitForURL(`${outside}/target`);
  expect(await popups(worker)).toEqual([]);
});

test('OPEN-7, OPEN-4: a pinned tab that became a popup keeps its links inside', async ({ context, page, worker }) => {
  await context.newPage(); // keeps the source window open
  await page.bringToFront();
  await pinnedPage(page, worker);
  await addLink(page);
  await page.keyboard.press('Alt+P');
  await ready(page, { inPopup: true });
  await page.click('#out');
  await page.waitForURL(`${outside}/target`);
  expect(await popups(worker)).toHaveLength(1);
});
