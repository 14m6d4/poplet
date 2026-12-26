const { test, expect, popups, popupIds, newPopupId, openLinkPopup, focusWindow, windows } = require('./fixtures.js');

test.beforeEach(async ({ page, site, worker }) => {
  await page.goto(`${site}/links.html`);
});

const shift = { modifiers: ['Shift'] };
const white = 255;
const dimmed = 204; // 20% black over white

// The brightness the user sees, 0 to 255, at the top left and the bottom right of a white page.
async function shades(page) {
  const png = (await page.screenshot()).toString('base64');
  return page.evaluate(async (png) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
    const canvas = new OffscreenCanvas(image.width, image.height).getContext('2d');
    canvas.drawImage(image, 0, 0);
    return [[1, 1], [image.width - 2, image.height - 2]].map(([x, y]) => canvas.getImageData(x, y, 1, 1).data[0]);
  }, png);
}

const expectShade = (page, shade) => expect.poll(() => shades(page)).toEqual([shade, shade]);

async function open(page, worker, link = page.locator('#link')) {
  const before = (await popups(worker)).length;
  await link.click(shift);
  await expect.poll(() => popups(worker)).toHaveLength(before + 1);
}

async function close(worker, index = 0) {
  await worker.evaluate((id) => chrome.windows.remove(id), (await popups(worker))[index].id);
}

test('ACT-4: the source page is dimmed until its popup closes, and can be clicked meanwhile', async ({ page, worker }) => {
  await expectShade(page, white);
  await open(page, worker);
  await expectShade(page, dimmed);
  await page.click('#script');
  expect(await page.evaluate(() => clicks)).toEqual(['script']);
  await expectShade(page, dimmed);
  await close(worker);
  await expectShade(page, white);
});

test('ACT-4: the dimming goes away when the source window gets focus', async ({ page, worker }) => {
  // Auto-close would end the dimming too.
  await worker.evaluate(() => chrome.storage.sync.set({ autoClose: false }));
  const [source] = await windows(worker);
  await open(page, worker);
  await expectShade(page, dimmed);
  await focusWindow(worker, source.id);
  await expectShade(page, white);
  expect(await popups(worker)).toHaveLength(1);
});

test('ACT-4, SET-1: the options page changes the amount and turns dimming off', async ({ page, options, worker }) => {
  const amount = options.getByLabel('Dimming (%)');
  await expect(amount).toHaveValue('20');
  await amount.fill('60');
  await amount.blur();
  await page.bringToFront();
  await open(page, worker);
  await expectShade(page, 102);
  await close(worker);
  await expectShade(page, white);

  await options.getByLabel('Dim the source page').uncheck();
  await page.bringToFront();
  await open(page, worker);
  await page.waitForTimeout(500);
  await expectShade(page, white);
});

test('ACT-4, SET-1: a change to the dimming applies to a page that is already dimmed', async ({ page, options, worker }) => {
  await page.bringToFront();
  await open(page, worker);
  await expectShade(page, dimmed);
  const amount = options.getByLabel('Dimming (%)');
  await amount.fill('60');
  await amount.blur();
  await expectShade(page, 102);
  const dim = options.getByLabel('Dim the source page');
  await dim.uncheck();
  await expectShade(page, white);
  await dim.check();
  await expectShade(page, 102);
  await close(worker);
  await expectShade(page, white);
});

test('ACT-4: a popup opened from an iframe dims the whole source page', async ({ page, worker }) => {
  const link = page.frameLocator('#cross-origin').locator('#link');
  await link.waitFor();
  // Chromium drops input to a cross-origin iframe that moved within the last half second.
  await page.waitForTimeout(600);
  await open(page, worker, link);
  await expectShade(page, dimmed);
  await close(worker);
  await expectShade(page, white);
});

test('ACT-4: with several popups open the page stays dimmed, once, until the last one closes', async ({ page, worker }) => {
  await open(page, worker);
  await open(page, worker);
  await expectShade(page, dimmed);
  await close(worker, 1);
  await page.waitForTimeout(500);
  await expectShade(page, dimmed);
  await close(worker);
  await expectShade(page, white);
});

test('ACT-4: the dimming ends when the popup closes after the service worker was stopped', async ({ page, options, stopWorker }) => {
  await page.bringToFront();
  await open(page, options);
  await expectShade(page, dimmed);
  await stopWorker();
  await close(options);
  await page.bringToFront();
  await expectShade(page, white);
});

test('ACT-4: a source page that is reloaded or left is not dark', async ({ page, site, worker }) => {
  await open(page, worker);
  await expectShade(page, dimmed);
  await page.reload();
  await expectShade(page, white);
  await open(page, worker);
  await expectShade(page, dimmed);
  await page.goto(`${site}/frame.html`);
  await expectShade(page, white);
  for (const popup of await popups(worker)) await worker.evaluate((id) => chrome.windows.remove(id), popup.id);
  await page.evaluate(() => { setTimeout(() => history.back()); });
  await expect.poll(() => page.title()).toBe('Links');
  await expectShade(page, white);
});

test('ACT-4: a page that itself moved into a popup is not dimmed', async ({ page, worker }) => {
  await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ title: 'Links' });
    await chrome.tabs.create({}); // keeps the source window open
    await openPopup({ tabId: tab.id }, 'page', tab);
  });
  await expect.poll(() => popups(worker)).toHaveLength(1);
  await page.waitForTimeout(500);
  await expectShade(page, white);
});

test('ACT-4, OPEN-3: a duplicated page dims the original, not the copy', async ({ context, page, worker }) => {
  await worker.evaluate(() => chrome.storage.sync.set({ duplicatePage: true }));
  const opened = context.waitForEvent('page');
  await page.keyboard.press('Alt+P');
  const copy = await opened;
  await expect.poll(() => popups(worker)).toHaveLength(1);
  await expectShade(page, dimmed);
  await copy.waitForLoadState();
  await expectShade(copy, white);
});

// Makes the browser wait with new windows until finish() is called. Then it opens them, or gives an error.
async function holdWindows(worker) {
  await worker.evaluate(() => {
    const create = chrome.windows.create.bind(chrome.windows);
    globalThis.errors = [];
    self.addEventListener('unhandledrejection', ({ reason }) => errors.push(reason.message));
    // The amounts of dimming that pages are told from now on.
    globalThis.told = [];
    const send = chrome.tabs.sendMessage.bind(chrome.tabs);
    chrome.tabs.sendMessage = (id, message, ...rest) => {
      if (message.type === 'dim') told.push(message.amount);
      return send(id, message, ...rest);
    };
    globalThis.asked = 0;
    const answer = new Promise((resolve) => { globalThis.finish = resolve; });
    chrome.windows.create = async (options) => {
      asked++;
      if (await answer === 'fail') throw new Error('no window');
      return create(options);
    };
  });
  return {
    asked: () => expect.poll(() => worker.evaluate(() => asked)).toBe(1),
    finish: (how) => worker.evaluate((value) => finish(value), how),
  };
}

test('ACT-4: the page is dimmed at the click, and no longer when no popup opens', async ({ page, worker }) => {
  const { asked, finish } = await holdWindows(worker);
  await page.locator('#link').click(shift);
  await asked();
  await expectShade(page, dimmed);
  await finish('fail');
  await expect.poll(() => worker.evaluate(() => errors)).toEqual(['no window']);
  expect(await worker.evaluate(() => told)).toEqual([0]);
  await expectShade(page, white);
});

test('ACT-4: a popup that does not open leaves the dimming of another one', async ({ page, worker }) => {
  await open(page, worker);
  await expectShade(page, dimmed);
  const { asked, finish } = await holdWindows(worker);
  await page.locator('#link').click(shift);
  await asked();
  await finish('fail');
  await expect.poll(() => worker.evaluate(() => errors)).toEqual(['no window']);
  expect(await worker.evaluate(() => told)).toEqual([20]);
  await expectShade(page, dimmed);
  await close(worker);
  await expectShade(page, white);
});

test('ACT-4, ACT-3: a popup that closes before it is on record leaves no dimming, and can be reopened', async ({ page, worker }) => {
  await worker.evaluate(() => {
    const create = chrome.windows.create.bind(chrome.windows);
    chrome.windows.create = async (options) => {
      chrome.windows.create = create;
      const popup = await create(options);
      const removed = new Promise((resolve) => { chrome.windows.onRemoved.addListener(resolve); });
      await chrome.windows.remove(popup.id);
      await removed;
      return popup;
    };
  });
  await page.locator('#link').click(shift);
  const closed = () => worker.evaluate(async () => (await chrome.storage.session.get({ closedPopups: [] })).closedPopups.length);
  await expect.poll(closed).toBe(1);
  expect(await popupIds(worker)).toEqual([]);
  await expectShade(page, white);
});

test('ACT-4: the page does not stay dark when the extension is reloaded before the popup opens', async ({ page, worker }) => {
  const { asked } = await holdWindows(worker);
  await page.locator('#link').click(shift);
  await asked();
  await expectShade(page, dimmed);
  await worker.evaluate(() => { setTimeout(() => chrome.runtime.reload()); });
  await expectShade(page, white);
});

test('ACT-4: the page does not stay dark when the service worker is stopped before the popup opens', async ({ page, worker, stopWorker }) => {
  const { asked } = await holdWindows(worker);
  await page.locator('#link').click(shift);
  await asked();
  await expectShade(page, dimmed);
  await stopWorker();
  await expectShade(page, white);
});

test('ACT-4: a second click keeps the dimming of the first popup when the service worker is stopped', async ({ page, worker, options, stopWorker }) => {
  await page.bringToFront();
  await open(page, worker);
  await expectShade(page, dimmed);
  const { asked } = await holdWindows(worker);
  await page.locator('#link').click(shift);
  await asked();
  await stopWorker();
  await page.waitForTimeout(500);
  await expectShade(page, dimmed);
  await close(options);
  await expectShade(page, white);
});

test('ACT-4: the page stays dimmed while a popup needs long to open', async ({ page, worker }) => {
  const { asked, finish } = await holdWindows(worker);
  await page.locator('#link').click(shift);
  await asked();
  await page.waitForTimeout(6000);
  expect(await worker.evaluate(() => told)).toEqual([]);
  await expectShade(page, dimmed);
  await finish('open');
  await expect.poll(() => worker.evaluate(() => told)).toEqual([20]);
  await expectShade(page, dimmed);
  await close(worker);
  await expectShade(page, white);
});

test('ACT-4: a popup that is the source page is dimmed at the click, until the popup it opened closes', async ({ page, site, worker }) => {
  const { popup, id } = await openLinkPopup(page, worker, `${site}/popup.html`);
  const { asked, finish } = await holdWindows(worker);
  await popup.locator('#plain').click(shift);
  await asked();
  await expectShade(popup, dimmed);
  await finish('open');
  const next = await newPopupId(worker, [id]);
  await expectShade(popup, dimmed);
  await worker.evaluate((windowId) => chrome.windows.remove(windowId), next);
  await expectShade(popup, white);
});

// Lets the page of a window lose the focus and get it back with real events, which Playwright keeps from pages. The service
// worker does not hear of it, as when it needs long to start.
async function focusUnheard(page, worker) {
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await session.send('Emulation.setFocusEmulationEnabled', { enabled: false });
  await worker.evaluate(() => { onFocus = () => {}; });
  const [{ id }] = await windows(worker);
  const update = async (change, hasFocus) => {
    await worker.evaluate(([windowId, changed]) => chrome.windows.update(windowId, changed), [id, change]);
    await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(hasFocus);
  };
  return {
    leave: async () => {
      // A window behind its popup does not lose the focus in headless Chromium.
      await page.bringToFront();
      await update({ state: 'minimized' }, false);
    },
    goBack: () => update({ state: 'normal', focused: true }, true),
  };
}

// Works for a minimized window too, which has no picture.
const isDark = (page) => page.evaluate(() => [...document.querySelectorAll('html > [popover]')].some((cover) => cover.checkVisibility()));

test('ACT-4: the page is light while it has the focus, before the service worker has heard of it', async ({ page, worker }) => {
  await open(page, worker);
  await expectShade(page, dimmed);
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'));
    document.getElementById('script').focus();
  });
  await expectShade(page, dimmed);
  const { leave, goBack } = await focusUnheard(page, worker);
  await leave();
  expect(await isDark(page)).toBe(true);
  await goBack();
  await expectShade(page, white);
  // The popup got the focus back, for example after it opened a tab here.
  await leave();
  expect(await isDark(page)).toBe(true);
  await close(worker);
  await expect.poll(() => isDark(page)).toBe(false);
  await goBack();
  await expectShade(page, white);
});

test('ACT-4: a click right after going back dims the page again, before the service worker has heard of either', async ({ page, worker }) => {
  await open(page, worker);
  await expectShade(page, dimmed);
  const { leave, goBack } = await focusUnheard(page, worker);
  await leave();
  await goBack();
  await expectShade(page, white);
  const { asked, finish } = await holdWindows(worker);
  await page.locator('#link').click(shift);
  await asked();
  await expectShade(page, dimmed);
  await finish('open');
  await expect.poll(() => popups(worker)).toHaveLength(2);
  await close(worker, 1);
  await close(worker);
  await expectShade(page, white);
});

test('ACT-4: a page in an incognito window is dimmed until its popup closes', async ({ incognitoPopup, options }) => {
  // Playwright does not attach to incognito windows, but the extension can take a picture.
  const shade = () => options.evaluate(async () => {
    const { id } = (await chrome.windows.getAll()).find((window) => window.incognito && window.type === 'normal');
    const image = await createImageBitmap(await (await fetch(await chrome.tabs.captureVisibleTab(id, { format: 'png' }))).blob());
    const canvas = new OffscreenCanvas(image.width, image.height).getContext('2d');
    canvas.drawImage(image, 0, 0);
    return canvas.getImageData(1, 1, 1, 1).data[0];
  });
  await expect.poll(shade).toBe(dimmed);
  await options.evaluate((id) => chrome.windows.remove(id), incognitoPopup.id);
  await expect.poll(shade).toBe(white);
});

test('ACT-4: a page that is left while the popup opens is not dark after going back', async ({ page, site, worker }) => {
  const { asked, finish } = await holdWindows(worker);
  await page.locator('#link').click(shift);
  await asked();
  await expectShade(page, dimmed);
  await page.goto(`${site}/frame.html`);
  await expectShade(page, white);
  await finish('fail');
  await page.evaluate(() => { setTimeout(() => history.back()); });
  await expect.poll(() => page.title()).toBe('Links');
  await expectShade(page, white);
});

for (const setting of [{ dim: false }, { dimAmount: 0 }]) {
  test(`ACT-4, SET-1: with ${JSON.stringify(setting)} the click does not dim the page`, async ({ page, worker }) => {
    await worker.evaluate((value) => chrome.storage.sync.set(value), setting);
    await page.reload();
    const { asked, finish } = await holdWindows(worker);
    await page.locator('#link').click(shift);
    await asked();
    await expectShade(page, white);
    await finish('open');
    await expect.poll(() => popups(worker)).toHaveLength(1);
    await expectShade(page, white);
  });
}
