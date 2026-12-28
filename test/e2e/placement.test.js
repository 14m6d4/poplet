const { test, expect, popups, workArea } = require('./fixtures.js');

test.beforeEach(async ({ page, site, worker }) => {
  await page.goto(`${site}/links.html`);
});

const shift = { modifiers: ['Shift'] };
const nearPointer = (worker) => worker.evaluate(() => chrome.storage.sync.set({ position: 'pointer', defaultWidth: 900 }));

// Waits until a change on the options page is stored, so that the next popup uses it.
function stored(options, settings) {
  return expect.poll(() => options.evaluate(() => chrome.storage.sync.get())).toMatchObject(settings);
}

test('POS-1: a popup opens beside the pointer', async ({ page, worker }) => {
  await nearPointer(worker);
  await page.evaluate(() => addEventListener('mousedown', (event) => { window.pointer = [event.screenX, event.screenY]; }));
  await page.click('#link', shift);
  await expect.poll(() => popups(worker)).toHaveLength(1);
  const [x, y] = await page.evaluate(() => pointer);
  expect(await popups(worker)).toMatchObject([{ left: x + 10, top: y, width: 900, height: 900 }]);
});

test('POS-1: a popup opens beside the pointer at 200% page zoom', async ({ page, worker }) => {
  await nearPointer(worker);
  const at100 = await page.evaluate(() => ({ left: screenX + outerWidth - innerWidth, bottom: screenY + outerHeight }));
  await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ title: 'Links' });
    await chrome.tabs.setZoom(tab.id, 2);
  });
  await expect.poll(() => page.evaluate(() => devicePixelRatio)).toBe(2);
  const link = await page.locator('#link').boundingBox();
  const inner = await page.evaluate(() => innerHeight);
  await page.click('#link', shift);
  await expect.poll(() => popups(worker)).toHaveLength(1);
  const [{ left, top }] = await popups(worker);
  // The window frame, about 10 px, is the only part a page cannot measure.
  expect(Math.abs(left - 10 - (at100.left + 2 * (link.x + link.width / 2)))).toBeLessThan(20);
  expect(Math.abs(top - (at100.bottom - 2 * (inner - link.y - link.height / 2)))).toBeLessThan(20);
});

test('POS-1: a link opened by keyboard has no pointer, so its popup is centred on the display of the source window', async ({ page, worker }) => {
  await nearPointer(worker);
  await worker.evaluate(async () => {
    const half = (left) => ({ left, top: 0, width: 960, height: 1080 });
    chrome.system.display.getInfo = async () => [half(0), half(960)].map((area) => ({ bounds: area, workArea: area }));
    const [source] = await chrome.windows.getAll();
    await chrome.windows.update(source.id, { left: 1000, top: 0, width: 800, height: 700 });
  });
  await page.focus('#link');
  await page.keyboard.press('Shift+Enter');
  await expect.poll(() => popups(worker)).toMatchObject([{ left: 990, top: 90, width: 900, height: 900 }]);
});

test('POS-1, SET-1: the options page changes the position', async ({ page, options, worker }) => {
  const position = options.getByRole('combobox', { name: 'Position' });
  await expect(position).toHaveValue('centre');
  const area = await workArea(worker);
  const right = area.left + area.width - 1200;
  const bottom = area.top + area.height - 900;
  const centre = Math.round((area.left + right) / 2);
  const middle = Math.round((area.top + bottom) / 2);
  for (const [label, value, left, top] of [
    ['Bottom right corner', 'bottom-right', right, bottom], ['Left edge', 'left', area.left, middle], ['Centre', 'centre', centre, middle],
  ]) {
    await options.bringToFront();
    await position.selectOption(label);
    await stored(options, { position: value });
    await page.bringToFront();
    const before = (await popups(worker)).length;
    await page.click('#link', shift);
    await expect.poll(() => popups(worker)).toHaveLength(before + 1);
    expect((await popups(worker)).at(-1)).toMatchObject({ left, top });
  }
});

test('POS-2, SET-1: the options page changes the default size', async ({ page, options, worker }) => {
  const width = options.getByLabel('Default width');
  const height = options.getByLabel('Default height');
  await expect(width).toHaveValue('1200');
  await expect(height).toHaveValue('900');
  await width.fill('640');
  await height.fill('5000');
  await height.blur();
  await stored(options, { defaultWidth: 640, defaultHeight: 5000 });
  await page.bringToFront();
  await page.click('#link', shift);
  // Shrunk to the work area of the display.
  const { top, height: available } = await workArea(worker);
  await expect.poll(() => popups(worker)).toMatchObject([{ top, width: 640, height: available }]);
});

test('POS-2, SET-1: holding an arrow key stores the size it ends at, and the next change is stored too', async ({ options }) => {
  // The browser refuses more than 120 writes of synced settings in a minute.
  const width = options.getByLabel('Default width');
  await expect(width).toHaveValue('1200');
  await width.focus();
  for (let step = 0; step < 300; step++) await options.keyboard.down('ArrowUp');
  await options.keyboard.up('ArrowUp');
  await options.getByLabel('Dim the source page').uncheck();
  await stored(options, { defaultWidth: 1500, dim: false });
  await expect(width).toHaveValue('1500');
});

test('POS-2, SET-1: a size typed right after an arrow key step is stored as typed', async ({ options }) => {
  const width = options.getByLabel('Default width');
  await expect(width).toHaveValue('1200');
  await width.press('ArrowUp');
  await width.press('ControlOrMeta+A');
  // Slow enough that the step is stored between two digits.
  await width.pressSequentially('1000', { delay: 200 });
  await stored(options, { defaultWidth: 1201 });
  await expect(width).toHaveValue('1000');
  await width.blur();
  await stored(options, { defaultWidth: 1000 });
  await expect(width).toHaveValue('1000');
});

test('POS-2, SET-1: a size that changes elsewhere waits until the field is no longer edited', async ({ options }) => {
  const width = options.getByLabel('Default width');
  await expect(width).toHaveValue('1200');
  await width.press('End');
  await width.press('Backspace');
  await options.evaluate(() => chrome.storage.sync.set({ defaultWidth: 700 }));
  await options.waitForTimeout(500);
  await expect(width).toHaveValue('120');
  await width.press('0');
  await width.blur();
  await expect(width).toHaveValue('700');
});

test('POS-2, SET-1: a size changed just before the options page closes is stored', async ({ options, worker }) => {
  const width = options.getByLabel('Default width');
  await expect(width).toHaveValue('1200');
  await width.press('ArrowUp');
  await options.close();
  await stored(worker, { defaultWidth: 1201 });
});

test('POS-2, SET-1: the options page does not store a size that is not valid', async ({ options }) => {
  const width = options.getByLabel('Default width');
  for (const value of ['', '12', '640.5']) {
    await width.fill(value);
    await width.blur();
    expect(await width.evaluate((input) => input.validity.valid), value).toBe(false);
    await options.waitForTimeout(1000);
    expect(await options.evaluate(() => chrome.storage.sync.get()), value).toEqual({});
  }
});
