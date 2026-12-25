const { test, expect, popups, openLinkPopup, ready, useEngines, searches } = require('./fixtures.js');

test.beforeEach(async ({ page, site, worker }) => {
  await useEngines(worker, site);
  await page.goto(`${site}/text.html`);
});

test('KEY-1, ENG-1, OPEN-2: Alt+S searches the selected text with the first engine, unchanged but trimmed', async ({ page, worker }) => {
  await page.locator('#text').selectText();
  await page.keyboard.press('Alt+S');
  await expect.poll(() => searches(worker)).toEqual([['/first', 'C# & C++ 100% $&']]);
});

const places = [
  ['an input', (page) => page.locator('#input').selectText(), 'words in an input'],
  ['a textarea', (page) => page.locator('#area').selectText(), 'first line\nsecond line'],
  ['an open shadow root', (page) => page.click('#open-shadow', { clickCount: 3 }), 'text in an open shadow root'],
  ['a closed shadow root', (page) => page.click('#closed-shadow', { clickCount: 3 }), 'text in an closed shadow root'],
  ['an iframe', (page) => page.frameLocator('#frame').locator('#words').click({ clickCount: 3 }), 'words in a frame'],
];
for (const [place, select, text] of places) {
  test(`KEY-1, OPEN-2: Alt+S searches text selected in ${place}`, async ({ page, worker }) => {
    await select(page);
    await page.keyboard.press('Alt+S');
    await expect.poll(() => searches(worker)).toEqual([['/first', text]]);
  });
}

test('KEY-1: Alt+S searches nothing without a selection, or with one of spaces only', async ({ page, worker }) => {
  await page.keyboard.press('Alt+S');
  await page.fill('#input', '   ');
  await page.locator('#input').selectText();
  await page.keyboard.press('Alt+S');
  await page.waitForTimeout(500);
  expect(await popups(worker)).toEqual([]);
});

test('KEY-1: Alt+S never searches the text of a password field, also not after the focus has left it', async ({ page, worker }) => {
  await page.locator('#password').selectText();
  await page.keyboard.press('Alt+S');
  await page.focus('#button');
  // The browser keeps the selection in the field, and gives it as bullets.
  expect(await page.evaluate(() => getSelection().toString().length)).toBe(7);
  await page.keyboard.press('Alt+S');
  await page.waitForTimeout(500);
  expect(await popups(worker)).toEqual([]);
});

test('ENG-1: with no engine, Alt+S opens nothing', async ({ page, worker }) => {
  await useEngines(worker, '', []);
  await page.locator('#text').selectText();
  await page.keyboard.press('Alt+S');
  await page.waitForTimeout(500);
  expect(await popups(worker)).toEqual([]);
});

test('KEY-1, OPEN-4: Alt+S in a popup opens another popup', async ({ page, site, worker }) => {
  // Not text.html, which has an iframe: see addFrame.
  const { popup } = await openLinkPopup(page, worker, `${site}/one`);
  await popup.locator('h1').selectText();
  await popup.keyboard.press('Alt+S');
  await expect.poll(async () => (await popups(worker)).map(({ url }) => url).sort())
    .toEqual([`${site}/first?q=%2Fone`, `${site}/one`]);
});

test('KEY-1: Alt+S works after the service worker was stopped', async ({ page, worker, stopWorker }) => {
  await page.locator('#input').selectText();
  await stopWorker();
  await page.keyboard.press('Alt+S');
  await expect.poll(() => searches(worker)).toEqual([['/first', 'words in an input']]);
});

test('KEY-1, SET-1: the search hotkey is edited like the toggle, and open tabs follow', async ({ page, options, worker }) => {
  const search = options.getByRole('group', { name: 'Search the selected text' });
  const field = search.getByRole('textbox', { name: 'Hotkey' });
  await expect(field).toHaveValue('Alt+S');
  await field.press('Alt+P');
  await expect(options.locator('#hotkey-message')).toHaveText('Alt+P is already the hotkey for “Turn a page into a popup and back”.');
  await field.press('Alt+Y');
  await expect(field).toHaveValue('Alt+Y');

  await page.bringToFront();
  await ready(page);
  await page.locator('#input').selectText();
  await page.keyboard.press('Alt+S');
  await page.waitForTimeout(500);
  expect(await popups(worker)).toEqual([]);
  await page.keyboard.press('Alt+Y');
  await expect.poll(() => searches(worker)).toEqual([['/first', 'words in an input']]);

  await options.bringToFront();
  await search.getByRole('button', { name: 'Clear' }).click();
  await expect(field).toHaveValue('');
  await search.getByRole('button', { name: 'Reset' }).click();
  await expect(field).toHaveValue('Alt+S');
});
