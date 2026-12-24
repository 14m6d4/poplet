const { test, expect, popups, openLinkPopup } = require('./fixtures.js');

test.beforeEach(async ({ page, site, worker }) => {
  await page.goto(`${site}/form.html`);
});

const toggle = (options) => options.getByRole('group', { name: 'Turn a page into a popup and back' });
const field = (options) => toggle(options).getByRole('textbox', { name: 'Hotkey' });
const message = (options) => options.locator('#hotkey-message');

test('KEY-1: the page does not see a hotkey, and sees every other key', async ({ page, worker }) => {
  await page.keyboard.press('Alt+O');
  await page.keyboard.press('p');
  await page.keyboard.press('Alt+P');
  await expect.poll(() => popups(worker)).toHaveLength(1);
  const pressed = await page.evaluate(() => keys.filter((key) => !key.includes('Alt')));
  expect(pressed).toEqual(['keydown KeyO', 'keyup KeyO', 'keydown KeyP', 'keypress KeyP', 'keyup KeyP']);
});

test('KEY-1: a hotkey works while an iframe has the focus', async ({ page, worker }) => {
  await page.frameLocator('#frame').locator('#link').focus();
  await page.keyboard.press('Alt+P');
  await expect.poll(() => popups(worker)).toHaveLength(1);
});

test('KEY-1: holding a hotkey down fires it once', async ({ page, worker }) => {
  await page.keyboard.down('Alt');
  await page.keyboard.down('p');
  await expect.poll(() => popups(worker)).toHaveLength(1);
  await page.keyboard.down('p');
  await page.keyboard.down('p');
  await page.waitForTimeout(500);
  expect(await popups(worker)).toHaveLength(1);
  expect(await page.evaluate(() => keys.filter((key) => key.includes('KeyP')))).toEqual([]);
});

test('KEY-1: a key combination a page makes up does nothing', async ({ page, worker }) => {
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', code: 'KeyP', altKey: true })));
  await page.waitForTimeout(500);
  expect(await popups(worker)).toEqual([]);
});

test('KEY-1: AltGr combinations are left to the page', async ({ page, worker }) => {
  await page.keyboard.press('Control+Alt+P');
  await page.waitForTimeout(500);
  expect(await popups(worker)).toEqual([]);
  expect(await page.evaluate(() => keys)).toContain('keydown KeyP');
});

test('KEY-1, SET-1: a hotkey is recorded by pressing it, and open tabs follow', async ({ page, options, worker }) => {
  await expect(field(options)).toHaveValue('Alt+P');
  await field(options).press('Control+Shift+Y');
  await expect(field(options)).toHaveValue('Ctrl+Shift+Y');

  await page.bringToFront();
  await page.keyboard.press('Alt+P');
  await page.waitForTimeout(500);
  expect(await popups(worker)).toEqual([]);
  await page.keyboard.press('Control+Shift+Y');
  await expect.poll(() => popups(worker)).toHaveLength(1);

  await options.reload();
  await expect(field(options)).toHaveValue('Ctrl+Shift+Y');
});

test('KEY-1, SET-1: a combination held down is saved once, so that the next one is saved too', async ({ options }) => {
  // The browser refuses more than 120 writes of synced settings in a minute.
  await options.keyboard.down('Alt');
  await field(options).focus();
  for (let press = 0; press < 130; press++) await options.keyboard.down('y');
  await options.keyboard.up('y');
  await options.keyboard.up('Alt');
  await field(options).press('Alt+U');
  await expect(field(options)).toHaveValue('Alt+U');
  await expect.poll(() => options.evaluate(async () => (await chrome.storage.sync.get()).hotkeyToggle)).toBe('Alt+U');
});

test('KEY-1, SET-1: a hotkey can be cleared and reset, and open tabs follow', async ({ page, options, worker }) => {
  await toggle(options).getByRole('button', { name: 'Clear' }).click();
  await expect(field(options)).toHaveValue('');
  await page.bringToFront();
  await page.keyboard.press('Alt+P');
  await page.waitForTimeout(500);
  expect(await popups(worker)).toEqual([]);
  await options.reload();
  await expect(field(options)).toHaveValue('');

  await toggle(options).getByRole('button', { name: 'Reset' }).click();
  await expect(field(options)).toHaveValue('Alt+P');
  await page.bringToFront();
  await page.keyboard.press('Alt+P');
  await expect.poll(() => popups(worker)).toHaveLength(1);
});

test('KEY-1: a combination that cannot be a hotkey is refused with the reason', async ({ options }) => {
  for (const combination of ['p', 'Shift+P', 'Control+Alt+P']) {
    await field(options).press(combination);
    await expect(message(options)).toContainText('needs Ctrl, Alt or Meta, or is a function key');
    await expect(field(options)).toHaveValue('Alt+P');
    await field(options).press('Alt+P');
    await expect(message(options)).toHaveText('The hotkey for “Turn a page into a popup and back” is now Alt+P.');
  }
});

test('KEY-1, ACT-2: the hotkey of pin is changed like the toggle', async ({ page, options, site, worker }) => {
  const input = options.getByRole('group', { name: 'Pin or unpin a popup' }).getByRole('textbox');
  await expect(input).toHaveValue('Alt+K');
  await input.press('Alt+P');
  await expect(message(options)).toHaveText('Alt+P is already the hotkey for “Turn a page into a popup and back”.');
  await input.press('Alt+J');
  await expect(input).toHaveValue('Alt+J');
  await page.bringToFront();
  const { popup } = await openLinkPopup(page, worker, `${site}/one`);
  await popup.keyboard.press('Alt+K');
  await popup.waitForTimeout(500);
  expect(await popup.title()).toBe('/one');
  await popup.keyboard.press('Alt+J');
  await expect.poll(() => popup.title()).toBe('📌 /one');
});

test('KEY-1: Tab leaves the hotkey field', async ({ options }) => {
  await field(options).focus();
  await options.keyboard.press('Tab');
  await expect(toggle(options).getByRole('button', { name: 'Clear' })).toBeFocused();
  await expect(message(options)).toBeEmpty();
});

test('KEY-1: a combination another action has is refused, and that action is named', async ({ options }) => {
  // A second action, added the way every hotkey is: a setting and a control.
  await options.evaluate(() => {
    SETTINGS.hotkeyOther = { ...SETTINGS.hotkeyToggle, fallback: 'Alt+O' };
    const other = document.querySelector('fieldset.hotkey').cloneNode(true);
    other.querySelector('legend').textContent = 'Other action';
    other.querySelector('input').name = 'hotkeyOther';
    document.querySelector('fieldset.hotkey').after(other);
    return showSettings(Object.keys(SETTINGS));
  });
  const other = options.getByRole('group', { name: 'Other action' });
  await expect(other.getByRole('textbox')).toHaveValue('Alt+O');

  await field(options).press('Alt+O');
  await expect(message(options)).toHaveText('Alt+O is already the hotkey for “Other action”.');
  await expect(field(options)).toHaveValue('Alt+P');

  // The default of one action can be taken by another one too.
  await field(options).press('Alt+Y');
  await other.getByRole('textbox').press('Alt+P');
  await toggle(options).getByRole('button', { name: 'Reset' }).click();
  await expect(message(options)).toHaveText('Alt+P is already the hotkey for “Other action”.');
  await expect(field(options)).toHaveValue('Alt+Y');

  // Any number of actions can have none.
  await other.getByRole('button', { name: 'Clear' }).click();
  await toggle(options).getByRole('button', { name: 'Clear' }).click();
  await expect(message(options)).toHaveText('“Turn a page into a popup and back” has no hotkey now.');
  await expect(field(options)).toHaveValue('');
});

test('KEY-1: the options page says where hotkeys cannot work and what to use there', async ({ options }) => {
  const note = options.getByText('Hotkeys do not work');
  for (const text of ['browser pages', 'extension stores', 'address bar', 'context menu', 'toolbar icon']) {
    await expect(note).toContainText(text);
  }
});
