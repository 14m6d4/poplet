const { test, expect, windows, popups, workArea, focusWindow, ready } = require('./fixtures.js');

test.beforeEach(async ({ page, site, worker }) => {
  // Some tests focus a normal window while a link popup is open.
  await worker.evaluate(() => chrome.storage.sync.set({ autoClose: false }));
  await page.goto(`${site}/form.html`);
});

test('OPEN-3, ACT-1: toggling a page there and back keeps its form input and JavaScript state', async ({ context, page, site, worker }) => {
  const other = await context.newPage(); // keeps the source window open
  const [source] = await windows(worker);
  await page.fill('#text', 'half a sentence');
  await page.evaluate(() => { window.state = { count: 7 }; });
  await page.bringToFront();

  await page.keyboard.press('Alt+P');
  await expect.poll(() => popups(worker)).toMatchObject([{ url: `${site}/form.html` }]);
  expect(await windows(worker)).toHaveLength(2);
  expect(await page.evaluate(() => [document.getElementById('text').value, state.count])).toEqual(['half a sentence', 7]);

  await page.keyboard.press('Alt+P');
  await expect.poll(() => popups(worker)).toEqual([]);
  expect(await page.evaluate(() => [document.getElementById('text').value, state.count])).toEqual(['half a sentence', 7]);
  await expect.poll(() => activeTab(worker, source.id)).toBe(`${site}/form.html`);
  await other.close();
});

test('ACT-1: a promoted link popup goes to its source window, not to the last focused one', async ({ page, site, worker }) => {
  const [source] = await windows(worker);
  const popup = await openLinkPopup(page, worker);
  await openWindow(worker, `${site}/later`);
  await promoteByHotkey(popup, worker);
  await expect.poll(() => activeTab(worker, source.id)).toBe(`${site}/target`);
});

test('ACT-1: without its source window a popup goes to the last focused normal window', async ({ page, site, worker }) => {
  const [source] = await windows(worker);
  await openWindow(worker, `${site}/earlier`);
  const last = await openWindow(worker, `${site}/last`);
  const popup = await openLinkPopup(page, worker);
  await worker.evaluate((id) => chrome.windows.remove(id), source.id);
  await promoteByHotkey(popup, worker);
  await expect.poll(() => activeTab(worker, last)).toBe(`${site}/target`);
});

test('ACT-1: a page that was the only tab of the only window comes back in a new window', async ({ page, site, worker }) => {
  const [source] = await windows(worker);
  await page.keyboard.press('Alt+P');
  await expect.poll(async () => (await windows(worker)).map(({ type }) => type)).toEqual(['popup']);
  await page.keyboard.press('Alt+P');
  await expect.poll(() => windows(worker)).toMatchObject([{ type: 'normal', url: `${site}/form.html` }]);
  expect((await windows(worker))[0].id).not.toBe(source.id);
});

test('ACT-1: maximizing a popup promotes it, also after the service worker was stopped', async ({ page, site, options, worker, stopWorker }) => {
  const [source] = await windows(worker);
  await openLinkPopup(page, worker);
  const [{ id }] = await popups(worker);
  await stopWorker();
  // From the options page, so that only the browser's event can start the worker again.
  await options.evaluate((popupId) => chrome.windows.update(popupId, { state: 'maximized' }), id);
  await expect.poll(() => popups(options)).toEqual([]);
  await expect.poll(() => activeTab(options, source.id)).toBe(`${site}/target`);
});

test('ACT-1: an incognito popup never goes to a normal window that is not incognito', async ({ incognitoPopup, options, site }) => {
  const source = (await windows(options)).find(({ type, incognito }) => type === 'normal' && incognito);
  await options.evaluate((id) => chrome.windows.remove(id), source.id);
  await options.evaluate((id) => chrome.windows.update(id, { state: 'maximized' }), incognitoPopup.id);
  await expect.poll(async () => (await windows(options)).filter(({ incognito }) => incognito))
    .toMatchObject([{ type: 'normal', url: `${site}/target` }]);
});

test('ACT-1: the last focused window on its own side of incognito gets the tab, whatever had the focus since', async ({ context, incognitoPopup, options, site }) => {
  const source = (await windows(options)).find(({ type, incognito }) => type === 'normal' && incognito);
  const [last] = await options.evaluate(async (urls) => {
    const ids = [];
    for (const url of urls) ids.push((await chrome.windows.create({ incognito: true, url })).id);
    return ids;
  }, [`${site}/last`, `${site}/newest`]);
  await options.evaluate((id) => chrome.windows.remove(id), source.id);
  // Allowing incognito restarted the extension, so this is not the worker of the fixture.
  await focusWindow(context.serviceWorkers().at(-1), last);
  await options.evaluate(() => chrome.windows.create({}));
  await expect.poll(() => options.evaluate(async () => (await chrome.windows.getLastFocused()).incognito)).toBe(false);
  await options.evaluate((id) => chrome.windows.update(id, { state: 'maximized' }), incognitoPopup.id);
  await expect.poll(() => popups(options)).toEqual([]);
  await expect.poll(() => activeTab(options, last)).toBe(`${site}/target`);
});

test('ACT-1: resizing a popup to the whole work area or restoring a maximized one does not promote it', async ({ page, options, worker }) => {
  const promote = options.getByLabel('Maximizing a popup turns it into a tab');
  await openLinkPopup(page, worker);
  const [{ id }] = await popups(worker);
  const change = (update) => worker.evaluate(([popupId, update]) => chrome.windows.update(popupId, update), [id, update]);
  const area = await workArea(worker);
  await change({ left: area.left, top: area.top, width: area.width, height: area.height });
  await page.waitForTimeout(1000);
  expect(await popups(worker)).toMatchObject([{ id, width: area.width, height: area.height }]);

  await change({ left: 100, top: 100, width: 700, height: 500 });
  await promote.uncheck();
  await change({ state: 'maximized' });
  await page.waitForTimeout(1000);
  await promote.check();
  await change({ state: 'normal' });
  await page.waitForTimeout(1000);
  expect(await popups(worker)).toMatchObject([{ id, width: 700, height: 500 }]);
});

test('ACT-1: a maximized popup is promoted when its event still says normal', async ({ page, worker }) => {
  const id = await maximizeUnnoticed(page, worker);
  await worker.evaluate(async (popupId) => {
    chrome.windows.onBoundsChanged.dispatch({ ...await chrome.windows.get(popupId), state: 'normal' });
  }, id);
  await expect.poll(() => popups(worker)).toEqual([]);
});

test('ACT-1: a popup that is maximized before it is on record is promoted too', async ({ page, worker }) => {
  const id = await maximizeUnnoticed(page, worker);
  await worker.evaluate(async (popupId) => {
    const window = await chrome.windows.get(popupId);
    const record = await chrome.storage.session.get('popups');
    await chrome.storage.session.set({ popups: {} });
    chrome.windows.onBoundsChanged.dispatch(window);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await chrome.storage.session.set(record);
  }, id);
  await expect.poll(() => popups(worker)).toEqual([]);
});

test('OPEN-3: with the option on, the page is duplicated and the original tab stays', async ({ page, site, options, worker }) => {
  const [source] = await windows(worker);
  const duplicate = options.getByLabel('Duplicate the page instead of moving its tab');
  await expect(duplicate).not.toBeChecked();
  await duplicate.check();
  await page.bringToFront();
  await page.fill('#text', 'still here');
  await page.keyboard.press('Alt+P');
  await expect.poll(() => popups(worker)).toMatchObject([{ url: `${site}/form.html` }]);
  await expect.poll(() => activeTab(worker, source.id)).toBe(`${site}/form.html`);
  expect(await page.inputValue('#text')).toBe('still here');
});

test('KEY-1, CLOSE-4: the hotkey does nothing to a foreign popup', async ({ context, page, site, worker }) => {
  const opened = context.waitForEvent('page');
  await page.evaluate(() => { open('/sign-in', '', 'popup,width=400,height=400'); });
  const signIn = await opened;
  await signIn.waitForURL('**/sign-in');
  await ready(signIn);
  const before = await popups(worker);
  await signIn.keyboard.press('Alt+P');
  await signIn.waitForTimeout(500);
  expect(await popups(worker)).toEqual(before);
});

// Opens a link popup from the page and gives its Playwright page.
async function openLinkPopup(page, worker) {
  await page.bringToFront();
  await page.frameLocator('#frame').locator('#link').click({ modifiers: ['Shift'] });
  let popup;
  await expect.poll(() => {
    popup = page.context().pages().find((opened) => opened.url().endsWith('/target'));
    return Boolean(popup);
  }).toBe(true);
  await popup.waitForLoadState();
  await ready(popup);
  await expect.poll(() => worker.evaluate(async () => Object.keys((await chrome.storage.session.get('popups')).popups ?? {}))).toHaveLength(1);
  return popup;
}

// Opens a link popup and maximizes it with the option off, then turns the option on: the popup is maximized, and the
// event that says so is past. Gives its window id.
async function maximizeUnnoticed(page, worker) {
  await openLinkPopup(page, worker);
  const [{ id }] = await popups(worker);
  await worker.evaluate(async (popupId) => {
    await chrome.storage.sync.set({ promoteOnMaximize: false });
    await chrome.windows.update(popupId, { state: 'maximized' });
  }, id);
  await page.waitForTimeout(1000);
  await worker.evaluate(() => chrome.storage.sync.set({ promoteOnMaximize: true }));
  return id;
}

async function promoteByHotkey(popup, worker) {
  await popup.keyboard.press('Alt+P');
  await expect.poll(() => popups(worker)).toEqual([]);
}

function openWindow(worker, url) {
  return worker.evaluate(async (target) => (await chrome.windows.create({ url: target })).id, url);
}

function activeTab(worker, windowId) {
  return worker.evaluate(async (id) => (await chrome.tabs.query({ windowId: id, active: true }))[0]?.url, windowId);
}
