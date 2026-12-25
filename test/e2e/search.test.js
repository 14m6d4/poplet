const { test, expect, popups, ready, useEngines, searches } = require('./fixtures.js');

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
  ['an open shadow root', (page) => page.click('#open-shadow', { clickCount: 3 }), 'text in an open shadow root'],
  ['an iframe', (page) => page.frameLocator('#frame').locator('#words').click({ clickCount: 3 }), 'words in a frame'],
];
for (const [place, select, text] of places) {
  test(`KEY-1, OPEN-2: Alt+S searches text selected in ${place}`, async ({ page, worker }) => {
    await select(page);
    await page.keyboard.press('Alt+S');
    await expect.poll(() => searches(worker)).toEqual([['/first', text]]);
  });
}

test('KEY-1: Alt+S searches nothing with a selection of spaces only', async ({ page, worker }) => {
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

test('KEY-1, SET-1: the search hotkey is edited like the toggle, and open tabs follow', async ({ page, options, worker }) => {
  const search = options.getByRole('group', { name: 'Search the selected text' });
  const field = search.getByRole('textbox', { name: 'Hotkey' });
  await expect(field).toHaveValue('Alt+S');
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
