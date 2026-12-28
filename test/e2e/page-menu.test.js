const { test, expect, popups, windows, workArea, focusWindow, clickMenu, ready, openLinkPopup, popupIds, useEngines, searches, icon } = require('./fixtures.js');

test.beforeEach(async ({ page, site, worker }, { title }) => {
  if (title.includes('POS-1')) await worker.evaluate(() => chrome.storage.sync.set({ position: 'pointer', defaultWidth: 900 }));
  await page.goto(`${site}/form.html`);
});

// The items the browser has, out of these. It only lets an item be changed that is there.
function itemsThere(worker, ids = ['openPage', 'promote', 'pin', 'openTarget', 'search', 'engine-0', 'engine-1']) {
  return worker.evaluate(async (items) => {
    const there = await Promise.all(items.map((id) => chrome.contextMenus.update(id, {}).then(() => true, () => false)));
    return items.filter((id, index) => there[index]);
  }, ids);
}

// The items that depend on the window in front, out of what the browser has.
const pageItems = (worker) => itemsThere(worker, ['openPage', 'promote', 'pin']);

const sizes = ['Mobile size', 'Half screen', 'Default size'];

// No API tells what the items are, so the service worker keeps what it creates. Call this again after
// a stop of the worker.
async function watchItems(worker) {
  await worker.evaluate(() => {
    globalThis.items = new Map();
    const { create, update, remove, removeAll } = chrome.contextMenus;
    chrome.contextMenus.create = (item, ...rest) => { items.set(item.id, item); return create(item, ...rest); };
    chrome.contextMenus.update = async (id, changes) => {
      await update(id, changes);
      if (items.has(id)) items.set(id, { ...items.get(id), ...changes });
    };
    chrome.contextMenus.remove = (id) => { items.delete(id); return remove(id); };
    chrome.contextMenus.removeAll = () => { items.clear(); return removeAll(); };
  });
}

// The items that match a right-click on this. Hidden ones count: from two at the top on, the browser puts all
// of them in a submenu named after the extension, also when only one can be seen.
function itemsFor(worker, context) {
  return worker.evaluate((about) => [...items.values()].filter(({ contexts }) => contexts.includes(about))
    .map(({ title, parentId }) => (parentId ? `${parentId} > ${title}` : title)), context);
}

test('OPEN-3, ACT-1: the context menu turns a page into a popup and back', async ({ context, page, site, worker }) => {
  await context.newPage(); // keeps the source window open
  await page.bringToFront();
  const [source] = await windows(worker);
  await clickMenu(worker, 'openPage', source.id);
  await expect.poll(() => popups(worker)).toMatchObject([{ url: `${site}/form.html` }]);
  await clickMenu(worker, 'promote', (await popups(worker))[0].id);
  await expect.poll(() => popups(worker)).toEqual([]);
  expect(await windows(worker)).toMatchObject([{ id: source.id }]);
});

test('OPEN-3, ACT-1: a page is offered the popup and a popup is offered the tab, also after a stop of the service worker', async ({ context, page, options, worker, stopWorker }) => {
  await context.newPage();
  await page.bringToFront();
  const [source] = await windows(worker);
  await focusWindow(worker, source.id);
  await expect.poll(() => pageItems(worker)).toEqual(['openPage']);

  await page.keyboard.press('Alt+P');
  await expect.poll(() => popups(worker)).toHaveLength(1);
  await expect.poll(() => pageItems(worker)).toEqual(['promote', 'pin']);

  await stopWorker();
  await options.evaluate(() => { chrome.runtime.sendMessage({ type: 'wake' }); }); // evaluate() on a stopped worker waits
  await focusWindow(worker, source.id);
  await expect.poll(() => pageItems(worker)).toEqual(['openPage']);
  await focusWindow(worker, (await popups(worker))[0].id);
  await expect.poll(() => pageItems(worker)).toEqual(['promote', 'pin']);
});

test('OPEN-1, OPEN-2: the context menu opens a bare image, and the link of an image that is in one', async ({ site, worker }) => {
  const [source] = await windows(worker);
  await clickMenu(worker, 'openTarget', source.id, { srcUrl: `${site}/image.svg` });
  await expect.poll(() => popups(worker)).toMatchObject([{ url: `${site}/image.svg` }]);
  await clickMenu(worker, 'openTarget', source.id, { linkUrl: `${site}/target`, srcUrl: `${site}/image.svg?linked` });
  await expect.poll(async () => (await popups(worker)).map(({ url }) => url).sort()).toEqual([`${site}/image.svg`, `${site}/target`]);
});

test('POS-1, OPEN-1: a popup from the context menu opens next to where the menu was, also in an iframe', async ({ page, site, worker }) => {
  await useEngines(worker, site);
  await page.goto(`${site}/text.html`);
  const [source] = await windows(worker);
  const target = page.frameLocator('#frame').locator('#words');
  // The browser names the frame of a menu click. A hotkey without a selection does nothing but tell which that is.
  await worker.evaluate(() => chrome.runtime.onMessage.addListener((message, sender) => { globalThis.frameId = sender.frameId; }));
  await target.click();
  await page.keyboard.press('Alt+S');
  await expect.poll(() => worker.evaluate(() => globalThis.frameId)).toBeGreaterThan(0);
  const frameId = await worker.evaluate(() => globalThis.frameId);

  await target.evaluate(() => addEventListener('contextmenu', (event) => { window.at = [event.screenX, event.screenY]; }));
  await target.click({ button: 'right' });
  const [x, y] = await target.evaluate(() => window.at);
  await clickMenu(worker, 'openTarget', source.id, { linkUrl: `${site}/target`, frameId });
  // Right of the pointer, and as high as the work area leaves room for 900.
  const area = await workArea(worker);
  await expect.poll(() => popups(worker)).toMatchObject([{ left: x + 10, top: Math.min(y, area.top + area.height - 900) }]);
});

test('POS-1, OPEN-3: a page that the context menu turns into a popup opens next to where the menu was', async ({ context, page, worker }) => {
  await context.newPage(); // keeps the source window open
  await page.bringToFront();
  const [source] = await windows(worker);
  const area = await workArea(worker);
  await page.evaluate(() => addEventListener('contextmenu', (event) => { window.at = [event.screenX, event.screenY]; }));
  await page.mouse.click(50, 300, { button: 'right' });
  const [x, y] = await page.evaluate(() => window.at);
  await clickMenu(worker, 'openPage', source.id);
  await expect.poll(() => popups(worker)).toMatchObject([{ left: x + 10, top: Math.min(y, area.top + area.height - 900) }]);
});

// The page answers nothing until the dialog that this gives is closed.
async function freeze(page) {
  const dialog = page.waitForEvent('dialog');
  await page.evaluate(() => { setTimeout(() => alert('busy')); });
  return dialog;
}

// Right-clicks the page there, and waits until the service worker knows. Gives the point on the screen.
async function openMenu(page, worker, x, y) {
  await page.evaluate(() => addEventListener('contextmenu', (event) => { window.at = { x: event.screenX, y: event.screenY }; }));
  await page.mouse.click(x, y, { button: 'right' });
  const at = await page.evaluate(() => window.at);
  await expect.poll(() => lastMenu(worker)).toMatchObject({ pointer: at });
  return at;
}

const lastMenu = (worker) => worker.evaluate(async () => (await chrome.storage.session.get('lastMenu')).lastMenu);

// Where a popup of 900 x 900 goes: right of the pointer and as high as there is room for it, or in the centre.
async function placeFor(worker, pointer) {
  const { left, top, width, height } = await workArea(worker);
  if (pointer) return { left: pointer.x + 10, top: Math.min(pointer.y, top + height - 900) };
  return { left: Math.round(left + (width - 900) / 2), top: Math.round(top + (height - 900) / 2) };
}

test('POS-1, OPEN-1: a page that is too busy to answer does not hold up the popup, which opens next to where the menu was', async ({ page, site, options, worker, stopWorker }) => {
  await page.bringToFront();
  const [source] = await windows(worker);
  const at = await openMenu(page, worker, 50, 300);
  await stopWorker();
  await options.evaluate(() => { chrome.runtime.sendMessage({ type: 'wake' }); }); // evaluate() on a stopped worker waits
  const dialog = await freeze(page);
  await clickMenu(worker, 'openTarget', source.id, { linkUrl: `${site}/target` });
  await expect.poll(() => popups(worker)).toMatchObject([await placeFor(worker, at)]);
  await dialog.accept();
});

test('POS-1: a menu opened with the keyboard in a busy page has no pointer, also after one with the mouse', async ({ page, site, worker }) => {
  const [source] = await windows(worker);
  await openMenu(page, worker, 50, 300);
  await page.keyboard.press('ContextMenu');
  await expect.poll(async () => (await lastMenu(worker)).pointer).toBeUndefined();
  const dialog = await freeze(page);
  await clickMenu(worker, 'openTarget', source.id, { linkUrl: `${site}/target` });
  await expect.poll(() => popups(worker)).toMatchObject([await placeFor(worker)]);
  await dialog.accept();
});

for (const [name, menuElsewhere] of [
  ['another tab', async ({ context, page, site, worker }) => {
    const other = await context.newPage();
    await other.goto(`${site}/form.html`);
    await ready(other);
    await openMenu(other, worker, 50, 300);
    await page.bringToFront();
  }],
  ['an iframe', async ({ page, site, worker }) => {
    await page.goto(`${site}/text.html`);
    await page.frameLocator('#frame').locator('#words').click({ button: 'right' });
    await expect.poll(async () => (await lastMenu(worker))?.frameId).toBeGreaterThan(0);
  }],
  ['the page before', async ({ page, site, worker }) => {
    await openMenu(page, worker, 50, 300);
    await page.goto(`${site}/text.html`);
  }],
]) {
  test(`POS-1: a popup from a busy page does not open where the menu of ${name} was`, async ({ context, page, site, worker }) => {
    const [source] = await windows(worker);
    await menuElsewhere({ context, page, site, worker });
    const dialog = await freeze(page);
    await clickMenu(worker, 'openTarget', source.id, { linkUrl: `${site}/target` });
    await page.waitForTimeout(500);
    expect(await popups(worker)).toEqual([]);
    await dialog.accept();
    await expect.poll(() => popups(worker)).toMatchObject([await placeFor(worker)]);
  });
}

// Edge shows a PDF in a guest of its own, and the browser gives a click in there no real tab.
for (const [name, noTab] of [['a tab without an id', { id: -1, windowId: -1, incognito: false }], ['no tab', undefined]]) {
  test(`OPEN-1, POS-1: the context menu opens links and searches from a PDF viewer, where a click has ${name}`, async ({ page, site, worker }) => {
    await useEngines(worker, site);
    const [source] = await windows(worker);
    const area = await workArea(worker);
    await focusWindow(worker, source.id);
    const click = (info) => worker.evaluate(([about, tab]) => chrome.contextMenus.onClicked.dispatch(about, tab), [info, noTab]);
    // The page around the viewer remembers an earlier menu, which is not where this one was.
    await page.mouse.click(5, 5, { button: 'right' });
    await click({ menuItemId: 'openTarget', linkUrl: `${site}/target` });
    await expect.poll(() => popups(worker)).toMatchObject([{
      url: `${site}/target`, left: Math.round(area.left + (area.width - 900) / 2), top: Math.round(area.top + (area.height - 900) / 2),
    }]);
    await click({ menuItemId: 'engine-1', selectionText: 'words' });
    await expect.poll(async () => (await popups(worker)).map(({ url }) => url).sort()).toEqual([`${site}/second?q=words`, `${site}/target`]);
  });
}

test('OPEN-2: the context menu leaves a target that is not HTTP(S) alone', async ({ page, worker, site }) => {
  const [source] = await windows(worker);
  await clickMenu(worker, 'openTarget', source.id, { linkUrl: 'mailto:someone@example.com', srcUrl: `${site}/image.svg` });
  await clickMenu(worker, 'openTarget', source.id, { srcUrl: 'data:image/svg+xml,<svg/>' });
  await page.waitForTimeout(500);
  expect(await popups(worker)).toEqual([]);
});

// The browser offers the item for the address of the image, and has no pattern that looks at the link around it.
test('OPEN-2: the context menu says why it does not open an image in a link that is not HTTP(S), until a click that works', async ({ site, worker }) => {
  const [source] = await windows(worker);
  await clickMenu(worker, 'openTarget', source.id, { linkUrl: 'javascript:void(0)', srcUrl: `${site}/image.svg` });
  await expect.poll(() => icon(worker)).toEqual({ badge: '!', title: 'The link of this image is not a web address, so it cannot open in a popup.' });
  expect(await popups(worker)).toEqual([]);

  await clickMenu(worker, 'openTarget', source.id, { linkUrl: `${site}/target`, srcUrl: `${site}/image.svg` });
  await expect.poll(() => popups(worker)).toMatchObject([{ url: `${site}/target` }]);
  await expect.poll(() => icon(worker)).toMatchObject({ badge: '' });
});

test('OPEN-2, ENG-1: the context menu searches the selected text with the engine that is picked', async ({ site, worker }) => {
  await useEngines(worker, site);
  const [source] = await windows(worker);
  await clickMenu(worker, 'engine-1', source.id, { selectionText: '  C# & C++ 100% $&  ' });
  await expect.poll(() => searches(worker)).toEqual([['/second', 'C# & C++ 100% $&']]);
});

test('OPEN-2, KEY-1: the context menu does not search what a password field gives', async ({ page, site, worker }) => {
  await useEngines(worker, site);
  const [source] = await windows(worker);
  await clickMenu(worker, 'engine-0', source.id, { selectionText: '•••••••' });
  await page.waitForTimeout(500);
  expect(await popups(worker)).toEqual([]);
});

test('OPEN-1, OPEN-4: the context menu opens links and searches from inside a popup', async ({ page, site, worker }) => {
  await useEngines(worker, site);
  const { id } = await openLinkPopup(page, worker, `${site}/popup-source`);
  await clickMenu(worker, 'openTarget', id, { linkUrl: `${site}/from-popup` });
  await expect.poll(() => popups(worker)).toHaveLength(2);
  await clickMenu(worker, 'engine-0', id, { selectionText: 'words' });
  await expect.poll(async () => (await popups(worker)).map(({ url }) => url).sort())
    .toEqual([`${site}/first?q=words`, `${site}/from-popup`, `${site}/popup-source`]);
});

test('ENG-1: one engine gives one item for selected text, several give a submenu in the order of the list', async ({ site, worker }) => {
  await watchItems(worker);
  await useEngines(worker, site, ['Only']);
  await expect.poll(() => itemsFor(worker, 'selection')).toEqual(['Search with Only']);
  await expect.poll(() => itemsThere(worker)).toEqual(['openPage', 'openTarget', 'engine-0']);

  await useEngines(worker, site, ['B', 'A', 'C']);
  await expect.poll(() => itemsFor(worker, 'selection')).toEqual(['Search in popup', 'search > B', 'search > A', 'search > C']);
  await expect.poll(() => itemsThere(worker)).toEqual(['openPage', 'openTarget', 'search', 'engine-0', 'engine-1']);

  await useEngines(worker, site, []);
  await expect.poll(() => itemsFor(worker, 'selection')).toEqual([]);
  await expect.poll(() => itemsThere(worker)).toEqual(['openPage', 'openTarget']);
});

// The browser reads && as &, and does not replace a %s that has an invisible character in it.
test('ENG-1: an engine with & or %s in its name is written so that the context menu shows that name', async ({ site, worker }) => {
  await watchItems(worker);
  await useEngines(worker, site, ['Q&A']);
  await expect.poll(() => itemsFor(worker, 'selection')).toEqual(['Search with Q&&A']);
  await useEngines(worker, site, ['Q&A', 'Find %s']);
  await expect.poll(() => itemsFor(worker, 'selection')).toEqual(['Search in popup', 'search > Q&&A', 'search > Find %\u{2060}s']);
});

test('ENG-1, OPEN-1: selected text, a link and an image each have one item at the top, also after a popup was in front', async ({ page, site, worker }) => {
  await watchItems(worker);
  await useEngines(worker, site, ['Only']);
  const [source] = await windows(worker);
  const { id } = await openLinkPopup(page, worker, `${site}/target`);
  await focusWindow(worker, id);
  await expect.poll(() => itemsFor(worker, 'page')).toEqual(['Move popup to a tab', 'Pin popup', ...sizes]);
  await focusWindow(worker, source.id);
  // Until auto-close is done, headless Chromium names the popup as the last focused window.
  await expect.poll(() => popupIds(worker)).toEqual([]);
  await expect.poll(() => itemsFor(worker, 'selection')).toEqual(['Search with Only']);
  for (const context of ['link', 'image']) await expect.poll(() => itemsFor(worker, context)).toEqual(['Open in popup']);
  await expect.poll(() => itemsFor(worker, 'page')).toEqual(['Open page in popup']);
});

test('ENG-1: changes in quick succession leave the menu of the last one', async ({ site, worker }) => {
  await watchItems(worker);
  for (const names of [['A', 'B'], ['C'], ['D', 'E']]) await useEngines(worker, site, names);
  await expect.poll(() => itemsFor(worker, 'selection')).toEqual(['Search in popup', 'search > D', 'search > E']);
  await expect.poll(() => itemsThere(worker)).toEqual(['openPage', 'openTarget', 'search', 'engine-0', 'engine-1']);
});

test('OPEN-1, SET-1: the context menu can be turned off, all of it, and on again', async ({ options, worker }) => {
  const all = ['openPage', 'openTarget', 'search', 'engine-0', 'engine-1'];
  await expect.poll(() => itemsThere(worker)).toEqual(all);
  const contextMenu = options.getByLabel('Context menu', { exact: true });
  await expect(contextMenu).toBeChecked();
  await contextMenu.uncheck();
  await expect.poll(() => itemsThere(worker)).toEqual([]);

  // A change of focus, or of the list of popups, brings no item back.
  const [source] = await windows(worker);
  await focusWindow(worker, source.id);
  await worker.evaluate(() => chrome.runtime.onStartup.dispatch());
  await options.waitForTimeout(500);
  expect(await itemsThere(worker)).toEqual([]);

  await contextMenu.check();
  await expect.poll(() => itemsThere(worker)).toEqual(all);
  await expect.poll(() => pageItems(worker)).toEqual(['openPage']);
});

test('OPEN-1, ACT-2: a menu that is off stays off when a popup is pinned, and is right about the pin when it is on again', async ({ page, site, worker }) => {
  await watchItems(worker);
  const { popup, id } = await openLinkPopup(page, worker, `${site}/one`);
  await focusWindow(worker, id);
  await expect.poll(() => itemsFor(worker, 'page')).toEqual(['Move popup to a tab', 'Pin popup', ...sizes]);
  await worker.evaluate(() => chrome.storage.sync.set({ contextMenu: false }));
  await expect.poll(() => itemsThere(worker)).toEqual([]);
  await popup.keyboard.press('Alt+K');
  await expect.poll(() => popup.title()).toBe('📌 /one');
  await popup.waitForTimeout(500);
  expect(await itemsThere(worker)).toEqual([]);

  await worker.evaluate(() => chrome.storage.sync.set({ contextMenu: true }));
  await expect.poll(() => itemsFor(worker, 'page')).toEqual(['Move popup to a tab', 'Unpin popup', ...sizes]);
});

test('ACT-2: the context menu pins a popup from inside a PDF viewer, where a click has no tab', async ({ page, site, worker }) => {
  const { id } = await openLinkPopup(page, worker, `${site}/titled.pdf`);
  await focusWindow(worker, id);
  await worker.evaluate(() => chrome.contextMenus.onClicked.dispatch({ menuItemId: 'pin' }));
  await expect.poll(() => worker.evaluate(async (windowId) => (await chrome.tabs.query({ windowId }))[0].title, id)).toBe('📌 My paper');
});

test('OPEN-1: the context menu keeps working and follows the engines after the service worker was stopped', async ({ site, options, worker, stopWorker }) => {
  await useEngines(worker, site);
  const [source] = await windows(worker);
  await stopWorker();
  await options.evaluate(() => { chrome.runtime.sendMessage({ type: 'wake' }); }); // evaluate() on a stopped worker waits
  await clickMenu(worker, 'engine-1', source.id, { selectionText: 'after a stop' });
  await expect.poll(() => searches(worker)).toEqual([['/second', 'after a stop']]);
  await expect.poll(() => popupIds(worker)).toHaveLength(1); // the page can load before the popup is on record

  await stopWorker();
  // From the options page, so that only the browser's event can start the worker again.
  await options.evaluate((url) => chrome.storage.sync.set({ engines: [{ name: 'Only', url }] }), `${site}/only?q=%s`);
  await expect.poll(() => itemsThere(options)).toEqual(['promote', 'pin', 'openTarget', 'engine-0']); // the popup is in front
});

test('OPEN-1: a browser restart builds the context menu again', async ({ worker }) => {
  await expect.poll(() => itemsThere(worker)).toHaveLength(5);
  await worker.evaluate(() => chrome.contextMenus.removeAll()); // as if the browser had lost them
  await worker.evaluate(() => chrome.runtime.onStartup.dispatch());
  await expect.poll(() => itemsThere(worker)).toHaveLength(5);
});

test('CLOSE-4: the context menu offers no page or popup action in a foreign popup and changes nothing there', async ({ page, worker }) => {
  await page.evaluate(() => { open('/sign-in', '', 'popup,width=400,height=400'); });
  await expect.poll(() => popups(worker)).toHaveLength(1);
  const before = await popups(worker);
  await focusWindow(worker, before[0].id);
  await expect.poll(() => pageItems(worker)).toEqual([]);
  for (const item of ['openPage', 'promote', 'pin']) await clickMenu(worker, item, before[0].id);
  await page.waitForTimeout(500);
  expect((await popups(worker)).map(({ id }) => id)).toEqual([before[0].id]);
});

test('ACT-2: the context menu of a popup pins and unpins it, and says which', async ({ page, site, worker }) => {
  await watchItems(worker);
  const { popup, id } = await openLinkPopup(page, worker, `${site}/one`);
  const label = () => worker.evaluate(() => items.get('pin')?.title);
  await expect.poll(label).toBe('Pin popup');
  await clickMenu(worker, 'pin', id);
  await expect.poll(() => popup.title()).toBe('📌 /one');
  await expect.poll(label).toBe('Unpin popup');
  await clickMenu(worker, 'pin', id);
  await expect.poll(() => popup.title()).toBe('/one');
  await expect.poll(label).toBe('Pin popup');
});
