const { test, expect, popups, windows, addFrame, useEngines, searches, icon } = require('./fixtures.js');

test.beforeEach(async ({ page, site, worker }) => {
  await useEngines(worker, site);
  await page.goto(`${site}/text.html`);
});

// Clicks the toolbar icon on the active tab of the first window, which no test can do by hand.
async function clickIcon(worker) {
  const [{ id }] = await windows(worker);
  await worker.evaluate(async (windowId) => {
    const [tab] = await chrome.tabs.query({ windowId, active: true });
    chrome.action.onClicked.dispatch(tab);
  }, id);
}

const setIcon = (worker, toolbarIcon) => worker.evaluate((value) => chrome.storage.sync.set({ toolbarIcon: value }), toolbarIcon);

const optionsPages = (context) => context.pages().filter((page) => page.url().endsWith('/options.html'));

test('OPEN-1, SET-1: the toolbar icon opens the options by default', async ({ context, worker }) => {
  await clickIcon(worker);
  await expect.poll(() => optionsPages(context)).toHaveLength(1);
  expect(await popups(worker)).toEqual([]);
});

test('OPEN-3, SET-1: the toolbar icon can be set to turn the page into a popup', async ({ context, page, options, site, worker }) => {
  const choice = options.getByLabel('Toolbar icon');
  await expect(choice).toHaveValue('options');
  await choice.selectOption({ label: 'Turns the page into a popup' });
  await page.bringToFront();
  await page.fill('#input', 'half a sentence');
  await clickIcon(worker);
  await expect.poll(async () => (await popups(worker)).map(({ url }) => url)).toEqual([`${site}/text.html`]);
  expect(await page.inputValue('#input')).toBe('half a sentence');
});

test('OPEN-3, KEY-1: the toolbar icon is the way in on a browser page', async ({ page, worker }) => {
  await setIcon(worker, 'page');
  await page.goto('chrome://version');
  await clickIcon(worker);
  // The browser does not tell an extension the address of its own pages, so the window is all there is to see.
  await expect.poll(async () => (await windows(worker)).map(({ type }) => type)).toEqual(['popup']);
});

test('OPEN-1, OPEN-2: the toolbar icon can be set to search the selected text', async ({ context, page, options, worker }) => {
  await options.getByLabel('Toolbar icon').selectOption({ label: 'Searches the selected text' });
  await page.bringToFront();
  await page.locator('#text').selectText();
  await clickIcon(worker);
  await expect.poll(() => searches(worker)).toEqual([['/first', 'C# & C++ 100% $&']]);
  expect(await icon(worker)).toMatchObject({ badge: '' });
  expect(optionsPages(context)).toHaveLength(1); // the one the test opened
});

test('OPEN-1: the toolbar icon searches the selection of the frame that has the focus', async ({ page, worker }) => {
  await setIcon(worker, 'search');
  await page.locator('#text').selectText(); // stays selected while the iframe gets the focus
  await page.frameLocator('#frame').locator('#words').click({ clickCount: 3 });
  await clickIcon(worker);
  await expect.poll(() => searches(worker)).toEqual([['/first', 'words in a frame']]);
});

test('OPEN-1: the toolbar icon searches a selection in a frame that no longer has the focus', async ({ page, site, worker }) => {
  await setIcon(worker, 'search');
  await page.goto(`${site}/plain`);
  const frame = await addFrame(page, { origin: site.replace('localhost', '127.0.0.1') });
  await frame.locator('#words').click({ clickCount: 3 });
  await page.click('h1'); // the focus goes to the top page, which has nothing selected
  await clickIcon(worker);
  await expect.poll(() => searches(worker)).toEqual([['/first', 'words in a frame']]);
});

test('OPEN-1: a toolbar icon that finds no selected text says so, until it finds one', async ({ page, worker }) => {
  await setIcon(worker, 'search');
  await page.locator('#password').selectText();
  await clickIcon(worker);
  await expect.poll(() => icon(worker)).toEqual({
    badge: '!', title: 'No selected text to search. Poplet cannot read browser pages or extension stores.',
  });
  expect(await popups(worker)).toEqual([]);

  await page.locator('#input').selectText();
  await clickIcon(worker);
  await expect.poll(() => searches(worker)).toEqual([['/first', 'words in an input']]);
  expect(await icon(worker)).toMatchObject({ badge: '' });
});

for (const toolbarIcon of ['options', 'page']) {
  test(`OPEN-1: a toolbar icon that says why it did nothing stops saying so once it is set to ${toolbarIcon} and clicked`, async ({ context, page, worker }) => {
    await context.newPage(); // keeps the first window open
    await page.bringToFront();
    await setIcon(worker, 'search');
    await clickIcon(worker);
    await expect.poll(() => icon(worker)).toMatchObject({ badge: '!' });
    const tabId = await worker.evaluate(async () => (await chrome.tabs.query({ title: 'Text' }))[0].id);
    await setIcon(worker, toolbarIcon);
    await clickIcon(worker);
    await expect.poll(() => worker.evaluate((id) => chrome.action.getBadgeText({ tabId: id }), tabId)).toBe('');
  });
}

test('OPEN-1: the toolbar icon set to search says so on a page it cannot read', async ({ page, worker }) => {
  await setIcon(worker, 'search');
  await page.goto('chrome://version');
  await clickIcon(worker);
  await expect.poll(() => icon(worker)).toMatchObject({ badge: '!', title: /cannot read browser pages/ });
  expect(await popups(worker)).toEqual([]);
});

test('ENG-1: the toolbar icon set to search says that there is no engine', async ({ page, worker }) => {
  await setIcon(worker, 'search');
  await useEngines(worker, '', []);
  await page.locator('#text').selectText();
  await clickIcon(worker);
  await expect.poll(() => icon(worker)).toMatchObject({ badge: '!', title: 'No engine to search with. Add one on the options page.' });
  expect(await popups(worker)).toEqual([]);
});

test('OPEN-1: the toolbar icon keeps working after the service worker was stopped and after a browser restart', async ({ page, options, worker, stopWorker }) => {
  await setIcon(worker, 'search');
  await page.bringToFront();
  await page.locator('#input').selectText();
  await stopWorker();
  await options.evaluate(() => { chrome.runtime.sendMessage({ type: 'wake' }); }); // evaluate() on a stopped worker waits
  await worker.evaluate(() => chrome.runtime.onStartup.dispatch());
  await clickIcon(worker);
  await expect.poll(() => searches(worker)).toEqual([['/first', 'words in an input']]);
});
