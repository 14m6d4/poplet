const { test, expect, windows, popups, popupIds, focusWindow, clickMenu, ready, openLinkPopup, newPopupId, useEngines } = require('./fixtures.js');

let normalId;

test.beforeEach(async ({ page, site, worker }) => {
  await page.goto(`${site}/source`);
  normalId = (await windows(worker))[0].id;
});

const urls = async (worker) => (await popups(worker)).map(({ url }) => url);
// Stands for the user, and waits until the window has the new bounds.
async function change(worker, id, update) {
  await worker.evaluate(([id, update]) => chrome.windows.update(id, update), [id, update]);
  if (!update.state) await expect.poll(async () => (await popups(worker)).find((window) => window.id === id)).toMatchObject(update);
}
// The window's close button.
const close = (worker, id) => worker.evaluate((id) => chrome.windows.remove(id), id);

// Presses the hotkey in a page and gives the popup it opens, once that is on record.
async function reopen(from, worker) {
  const before = await popupIds(worker);
  const opened = from.context().waitForEvent('page');
  await from.keyboard.press('Alt+Z');
  const popup = await opened;
  await popup.waitForLoadState();
  await ready(popup);
  const id = await newPopupId(worker, before);
  return { popup, id, window: (await popups(worker)).find((window) => window.id === id) };
}

const record = async (worker) => Object.values(await worker.evaluate(async () => (await chrome.storage.session.get('popups')).popups));

async function reopensNothing(from, worker) {
  const before = await windows(worker);
  await from.keyboard.press('Alt+Z');
  await from.waitForTimeout(700);
  expect(await windows(worker)).toEqual(before);
}

test('ACT-3: a closed popup comes back with its last URL, position, size and pin', async ({ page, site, worker }) => {
  const { popup, id } = await openLinkPopup(page, worker, `${site}/one`);
  await popup.goto(`${site}/two`);
  await popup.evaluate(() => history.pushState(null, '', '/three#part'));
  await popup.keyboard.press('Alt+K');
  await expect.poll(() => popup.title()).toBe('📌 /two');
  await change(worker, id, { left: 300, top: 200, width: 640, height: 480 });
  await close(worker, id);
  await expect.poll(() => popups(worker)).toEqual([]);

  const again = await reopen(page, worker);
  expect(again.window).toMatchObject({ url: `${site}/three#part`, left: 300, top: 200, width: 640, height: 480 });
  await expect.poll(() => again.popup.title()).toBe('📌 /three');
  await focusWindow(worker, normalId);
  await page.waitForTimeout(300);
  expect(await popupIds(worker)).toEqual([again.id]);
});

test('ACT-3: a popup that was only moved comes back where it was', async ({ page, site, worker }) => {
  const { id } = await openLinkPopup(page, worker, `${site}/one`);
  await change(worker, id, { left: 40, top: 30 });
  await page.waitForTimeout(1000);
  await close(worker, id);
  await expect.poll(() => popups(worker)).toEqual([]);
  expect((await reopen(page, worker)).window).toMatchObject({ left: 40, top: 30, width: 900, height: 900 });
});

test('ACT-3: a popup that was maximized or minimized comes back at the size it had before', async ({ page, site, worker }) => {
  await worker.evaluate(() => chrome.storage.sync.set({ promoteOnMaximize: false }));
  for (const state of ['maximized', 'minimized']) {
    const { id } = await openLinkPopup(page, worker, `${site}/one`);
    await change(worker, id, { left: 300, top: 200, width: 640, height: 480 });
    await page.waitForTimeout(700);
    await change(worker, id, { state });
    await page.waitForTimeout(700);
    await close(worker, id);
    await expect.poll(() => popups(worker)).toEqual([]);
    const again = await reopen(page, worker);
    expect(again.window, state).toMatchObject({ left: 300, top: 200, width: 640, height: 480 });
    await close(worker, again.id);
    await expect.poll(() => popups(worker)).toEqual([]);
  }
});

test('ACT-3, POS-1: a popup whose display is gone comes back inside one that is connected', async ({ page, site, worker }) => {
  const { id } = await openLinkPopup(page, worker, `${site}/one`);
  await change(worker, id, { left: 1100, top: 300, width: 700, height: 600 });
  await close(worker, id);
  await expect.poll(() => popups(worker)).toEqual([]);
  await worker.evaluate(() => {
    const area = { left: 0, top: 0, width: 1000, height: 500 };
    chrome.system.display.getInfo = async () => [{ bounds: area, workArea: area }];
  });
  expect((await reopen(page, worker)).window).toMatchObject({ left: 300, top: 0, width: 700, height: 500 });
});

test('ACT-3, CLOSE-1, CLOSE-3: a link popup comes back as a link popup and a page popup as a page popup', async ({ context, page, site, worker }) => {
  const source = await context.newPage(); // keeps the source window open
  await source.goto(`${site}/source`);
  await ready(source);
  await page.goto(`${site}/form.html`);
  await page.bringToFront();
  await page.keyboard.press('Alt+P');
  await expect.poll(() => popupIds(worker)).toHaveLength(1);
  await page.waitForTimeout(300); // the page hears that it is in a popup just after the popup is on record
  await page.keyboard.down('Escape');
  await expect.poll(() => popups(worker)).toEqual([]);
  await openLinkPopup(source, worker, `${site}/one`);
  await focusWindow(worker, normalId);
  await expect.poll(() => popups(worker)).toEqual([]);

  await reopen(source, worker);
  const { id } = await reopen(source, worker);
  expect(await urls(worker)).toEqual([`${site}/one`, `${site}/form.html`]);
  await focusWindow(worker, normalId);
  await expect.poll(() => popupIds(worker)).toEqual([id]);
  await page.waitForTimeout(300).catch(() => {});
  expect(await popupIds(worker)).toEqual([id]);
});

test('ACT-3, OPEN-1, OPEN-2: popups from the context menu and from a search come back as link popups, with their pin', async ({ page, site, worker }) => {
  await useEngines(worker, site);
  await page.goto(`${site}/text.html`);
  const opens = [
    () => clickMenu(worker, 'openTarget', normalId, { linkUrl: `${site}/one` }),
    () => clickMenu(worker, 'engine-1', normalId, { selectionText: 'words' }),
    async () => { await page.locator('#input').selectText(); await page.keyboard.press('Alt+S'); },
  ];
  for (const open of opens) {
    const before = await popupIds(worker);
    await open();
    const id = await newPopupId(worker, before);
    await clickMenu(worker, 'pin', id);
    await expect.poll(async () => (await record(worker))[0].pinned).toBe(true);
    await close(worker, id);
    await expect.poll(() => popupIds(worker)).toEqual([]);
  }
  for (const url of ['first?q=words%20in%20an%20input', 'second?q=words', 'one']) {
    expect((await reopen(page, worker)).window.url).toBe(`${site}/${url}`);
  }
  expect(await record(worker)).toMatchObject(Array(3).fill({ kind: 'link', pinned: true }));
});

test('ACT-3: repeating reopen walks back through the last 10 closed popups', async ({ page, site, worker }) => {
  for (let count = 1; count <= 11; count++) {
    const { id } = await openLinkPopup(page, worker, `${site}/${count}`);
    await close(worker, id);
    await expect.poll(() => popups(worker)).toEqual([]);
  }
  // Each time in the popup that came back last, as a user does.
  let from = page;
  for (let count = 11; count >= 2; count--) {
    const { popup, window } = await reopen(from, worker);
    expect(window.url).toBe(`${site}/${count}`);
    from = popup;
  }
  await reopensNothing(from, worker);
});

test('ACT-3, CLOSE-1, CLOSE-2: popups closed by auto-close, by Esc and by their close button come back', async ({ page, site, worker }) => {
  await openLinkPopup(page, worker, `${site}/auto`);
  await focusWindow(worker, normalId);
  await expect.poll(() => popups(worker)).toEqual([]);
  const { popup } = await openLinkPopup(page, worker, `${site}/esc`);
  await popup.keyboard.down('Escape');
  await expect.poll(() => popups(worker)).toEqual([]);
  await close(worker, (await openLinkPopup(page, worker, `${site}/button`)).id);
  await expect.poll(() => popups(worker)).toEqual([]);
  for (let count = 1; count <= 3; count++) await reopen(page, worker);
  expect(await urls(worker)).toEqual(['button', 'esc', 'auto'].map((name) => `${site}/${name}`));
});

test('ACT-3: two popups that close at the same moment both come back', async ({ page, site, worker }) => {
  const { id } = await openLinkPopup(page, worker, `${site}/one`);
  const { id: other } = await openLinkPopup(page, worker, `${site}/two`);
  await worker.evaluate((ids) => Promise.all(ids.map((id) => chrome.windows.remove(id))), [id, other]);
  await expect.poll(() => popups(worker)).toEqual([]);
  for (let count = 1; count <= 2; count++) await reopen(page, worker);
  expect((await urls(worker)).sort()).toEqual([`${site}/one`, `${site}/two`]);
});

test('ACT-3, ACT-1: a promoted popup is not reopened, however it was promoted', async ({ page, site, worker }) => {
  const { popup } = await openLinkPopup(page, worker, `${site}/one`);
  await popup.keyboard.press('Alt+P');
  await expect.poll(() => popups(worker)).toEqual([]);
  const { id } = await openLinkPopup(page, worker, `${site}/two`);
  await change(worker, id, { state: 'maximized' });
  await expect.poll(() => popups(worker)).toEqual([]);
  // Moved into a normal window by the user or another extension.
  const { id: moved } = await openLinkPopup(page, worker, `${site}/three`);
  await worker.evaluate(async ([from, windowId]) => {
    const [tab] = await chrome.tabs.query({ windowId: from });
    await chrome.tabs.move(tab.id, { windowId, index: -1 });
  }, [moved, normalId]);
  await expect.poll(() => popups(worker)).toEqual([]);
  await page.bringToFront();
  await reopensNothing(page, worker);
});

test('ACT-3, CLOSE-4: a foreign popup is not reopened', async ({ page, worker }) => {
  await page.evaluate(() => { open('/sign-in', '', 'popup,width=400,height=400'); });
  await expect.poll(() => popups(worker)).toHaveLength(1);
  await close(worker, (await popups(worker))[0].id);
  await expect.poll(() => popups(worker)).toEqual([]);
  await reopensNothing(page, worker);
});

test('ACT-3: an incognito popup is not reopened and nothing keeps its URL', async ({ incognitoPopup, options, page, site }) => {
  const tab = () => options.evaluate(async (windowId) => (await chrome.tabs.query({ windowId }))[0], incognitoPopup.id);
  // The popup is on record before its page has come.
  await expect.poll(async () => (await tab()).url).toBe(`${site}/target`);
  await options.evaluate(([id, url]) => chrome.tabs.update(id, { url }), [(await tab()).id, `${site}/target/later`]);
  await expect.poll(() => urls(options)).toEqual([`${site}/target/later`]);
  const kept = () => options.evaluate(async () => JSON.stringify([
    await chrome.storage.session.get(), await chrome.storage.local.get(), await chrome.storage.sync.get()]));
  expect(await kept()).not.toContain('/target');
  await close(options, incognitoPopup.id);
  await expect.poll(() => popups(options)).toEqual([]);
  await page.goto(`${site}/source`);
  await page.bringToFront();
  await reopensNothing(page, options);
  expect(await kept()).not.toContain('/target');
});

test('ACT-3: reopen works after the service worker was stopped, also when that was before the popup changed and closed', async ({ page, site, options, stopWorker }) => {
  // The options page stands in for the worker, so that only the events of the browser start it again.
  await page.bringToFront();
  const { popup, id } = await openLinkPopup(page, options, `${site}/one`);
  await stopWorker();
  await popup.goto(`${site}/two`);
  await expect.poll(() => record(options)).toMatchObject([{ url: `${site}/two` }]);
  await stopWorker();
  await change(options, id, { left: 300, top: 200, width: 640, height: 480 });
  await page.waitForTimeout(1000);
  await stopWorker();
  await close(options, id);
  await expect.poll(() => options.evaluate(async () => (await chrome.storage.session.get('closedPopups')).closedPopups)).toHaveLength(1);
  await stopWorker();
  expect((await reopen(page, options)).window).toMatchObject({ url: `${site}/two`, left: 300, top: 200, width: 640, height: 480 });
});

test('ACT-3, ACT-4, CLOSE-2, POS-2: a reopened popup is like any other popup', async ({ page, site, worker }) => {
  await close(worker, (await openLinkPopup(page, worker, `${site}/one`)).id);
  await expect.poll(() => popups(worker)).toEqual([]);
  const { popup, id } = await reopen(page, worker);
  await expect(page.locator('html > [popover]')).toBeVisible();
  await change(worker, id, { width: 700, height: 500 });
  await expect.poll(() => worker.evaluate(async () => (await chrome.storage.local.get()).siteSizes)).toEqual({ localhost: { width: 700, height: 500 } });
  await popup.keyboard.down('Escape');
  await expect.poll(() => popups(worker)).toEqual([]);
  await expect(page.locator('html > [popover]')).toHaveCount(0);
});

test('KEY-1, ACT-3: the hotkey of reopen is changed like the toggle', async ({ page, options, site, worker }) => {
  const group = options.getByRole('group', { name: 'Reopen the last closed popup' });
  const input = group.getByRole('textbox');
  await expect(input).toHaveValue('Alt+Z');
  await input.press('Alt+K');
  await expect(options.locator('#hotkey-message')).toHaveText('Alt+K is already the hotkey for “Pin or unpin a popup”.');
  await group.getByRole('button', { name: 'Clear' }).click();
  await page.bringToFront();
  await close(worker, (await openLinkPopup(page, worker, `${site}/one`)).id);
  await expect.poll(() => popups(worker)).toEqual([]);
  await reopensNothing(page, worker);
  await group.getByRole('button', { name: 'Reset' }).click();
  await page.bringToFront();
  await reopen(page, worker);
});

test('ACT-3: a popup that closes before its page has loaded comes back', async ({ context, page, site, worker }) => {
  await context.route('**/held', () => {}); // never answers
  await page.evaluate(() => { document.body.innerHTML = '<a href="/held">Held</a>'; });
  await page.click('a', { modifiers: ['Shift'] });
  await expect.poll(() => popupIds(worker)).toHaveLength(1);
  await close(worker, (await popupIds(worker))[0]);
  await expect.poll(() => popups(worker)).toEqual([]);
  await context.unroute('**/held');
  expect((await reopen(page, worker)).window.url).toBe(`${site}/held`);
});

test('ACT-3: reopen waits for a popup that is just closing', async ({ page, site, worker }) => {
  const { id } = await openLinkPopup(page, worker, `${site}/one`);
  // As when both events start the service worker.
  await worker.evaluate(async ([popupId, sourceId]) => {
    const [tab] = await chrome.tabs.query({ windowId: sourceId });
    chrome.tabs.onRemoved.dispatch(0, { windowId: popupId });
    chrome.runtime.onMessage.dispatch({ type: 'hotkeyReopen' }, { tab });
  }, [id, normalId]);
  await expect.poll(() => urls(worker)).toEqual([`${site}/one`, `${site}/one`]);
});
