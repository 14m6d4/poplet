const { test, expect, popups, popupIds, focusWindow, windows } = require('./fixtures.js');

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
  await expect.poll(() => worker.evaluate(() => chrome.storage.sync.get())).toEqual({ dimAmount: 60 });
  await page.bringToFront();
  await open(page, worker);
  await expectShade(page, 102);
  await close(worker);
  await expectShade(page, white);

  await options.getByLabel('Dim the source page').uncheck();
  await expect.poll(() => worker.evaluate(() => chrome.storage.sync.get())).toEqual({ dimAmount: 60, dim: false });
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

test('ACT-4, OPEN-3, ACT-1: a duplicated page dims the original until the popup is promoted', async ({ context, page, worker }) => {
  await worker.evaluate(() => chrome.storage.sync.set({ duplicatePage: true }));
  const opened = context.waitForEvent('page');
  await page.keyboard.press('Alt+P');
  const copy = await opened;
  await expect.poll(() => popups(worker)).toHaveLength(1);
  await expectShade(page, dimmed);
  await copy.waitForLoadState();
  await expectShade(copy, white);
  await copy.keyboard.press('Alt+P');
  await expect.poll(() => popups(worker)).toEqual([]);
  await page.bringToFront();
  await expectShade(page, white);
});

test('ACT-4: the dimming ends when a popup stops being one', async ({ page, worker }) => {
  await open(page, worker);
  await expectShade(page, dimmed);
  await worker.evaluate(() => updatePopups(() => ({})));
  await expectShade(page, white);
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
  // The page would get there by itself too, but only after 5 seconds.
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
  await expect.poll(() => shades(page), { timeout: 10000 }).toEqual([white, white]);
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
