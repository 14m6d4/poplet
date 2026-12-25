const { test, expect } = require('./fixtures.js');

// The names of the options in a group, as a screen reader gives them.
async function optionsIn(options, group) {
  const tree = await options.getByRole('region', { name: group }).ariaSnapshot();
  return [...tree.matchAll(/- (?:checkbox|combobox|spinbutton|group) "(.+?)"/g)].map(([, name]) => name);
}

test('SET-1: the options are in a Basic and an Advanced group, and are those the PRD names', async ({ options }) => {
  await expect(options.getByRole('heading', { level: 2 })).toHaveText(['Basic', 'Advanced']);
  await expect.poll(() => optionsIn(options, 'Basic')).toEqual([
    'Modifier+click', 'Modifier', 'Context menu', 'Toolbar icon',
    'Turn a page into a popup and back', 'Search the selected text', 'Pin or unpin a popup', 'Reopen the last closed popup',
    'Close link popups when I go back to a normal window', 'Keep link popups that are playing audio', 'Esc closes the focused popup',
    'Position', 'Default width', 'Default height', 'Remember size',
    'Engines', 'Engine 1', 'Engine 2',
  ]);
  expect(await optionsIn(options, 'Advanced')).toEqual([
    'Drag a link, an image or selected text, and drop it on nothing',
    'Double-tap the modifier with the pointer on a link, an image or selected text',
    'Long press on a link or an image', 'Long press time (ms)',
    'Duplicate the page instead of moving its tab', 'Maximizing a popup turns it into a tab',
    'Dim the source page', 'Dimming (%)',
    'Blocked sites',
  ]);
  // Nothing is outside the two groups, and no setting is without a control.
  const [controls, settings] = await options.evaluate(() => [
    [...document.querySelectorAll('section[aria-labelledby] [name]')].map(({ name }) => name), Object.keys(SETTINGS)]);
  expect(controls.sort()).toEqual(settings.sort());
});

// Presses Tab until this control has the focus. A key that does not get there is a trap.
async function tabTo(options, control) {
  for (let presses = 0; presses < 60; presses++) {
    await options.keyboard.press('Tab');
    if (await control.evaluate((element) => element === document.activeElement)) return;
  }
  throw new Error('Tab does not reach it');
}

test('SET-1: Tab passes every control once, in the order of the page, and Shift+Tab goes back', async ({ options }) => {
  await expect(options.getByRole('group', { name: 'Engine 2' })).toBeVisible();
  const count = await options.locator('input, select, button').count();
  expect(count).toBeGreaterThan(40);
  const focused = () => options.evaluate(() => [...document.querySelectorAll('input, select, button')].indexOf(document.activeElement));
  const passed = [];
  for (let index = 0; index < count; index++) {
    await options.keyboard.press('Tab');
    passed.push(await focused());
  }
  expect(passed).toEqual([...Array(count).keys()]);
  const back = [];
  for (let index = 1; index < count; index++) {
    await options.keyboard.press('Shift+Tab');
    back.push(await focused());
  }
  expect(back).toEqual([...Array(count - 1).keys()].reverse());
});

test('SET-1, KEY-1, ENG-1: a hotkey is recorded, an engine moved and options changed with the keyboard alone', async ({ options }) => {
  const stored = () => options.evaluate(() => chrome.storage.sync.get());
  const engine = (number) => options.getByRole('group', { name: `Engine ${number}` });
  await expect(engine(2)).toBeVisible();

  await tabTo(options, options.getByLabel('Modifier+click'));
  await options.keyboard.press('Space');
  const field = options.getByRole('group', { name: 'Pin or unpin a popup' }).getByRole('textbox');
  await tabTo(options, field);
  await options.keyboard.press('Alt+Y');
  await expect(field).toHaveValue('Alt+Y');

  await tabTo(options, engine(1).getByRole('button', { name: 'Move down' }));
  await options.keyboard.press('Enter');
  await expect(engine(2).getByLabel('Name')).toHaveValue('Google');
  await expect(engine(2).getByRole('button', { name: 'Move down' })).toBeFocused();
  await options.keyboard.press('Shift+Tab');
  await options.keyboard.press('Space');
  await expect(engine(1).getByLabel('Name')).toHaveValue('Google');
  await expect(engine(1).getByRole('button', { name: 'Move up' })).toBeFocused();
  await options.keyboard.press('Tab');
  await options.keyboard.press('Enter');

  await tabTo(options, options.getByLabel('Site', { exact: true }));
  await options.keyboard.type('example.com');
  await tabTo(options, options.getByRole('button', { name: 'Add site' }));
  await options.keyboard.press('Enter');
  await expect.poll(stored).toMatchObject({
    modifierClick: false, hotkeyPin: 'Alt+Y', engines: [{ name: 'Google Translate' }, { name: 'Google' }], blockedSites: ['example.com'],
  });
});

for (const colorScheme of ['light', 'dark']) {
  test(`SET-1: the page follows a ${colorScheme} system, with readable contrast`, async ({ options }) => {
    await options.emulateMedia({ colorScheme });
    await options.getByLabel('Site', { exact: true }).fill('example.com');
    // With the keyboard: after a click the browser shows no focus ring.
    await options.keyboard.press('Enter');
    const { page, tooWeak } = await options.evaluate(() => {
      // The formula of WCAG 2.
      const luminance = (color) => {
        const [red, green, blue] = color.match(/\d+/g).map((part) => part / 255)
          .map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4));
        return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
      };
      const contrast = (one, other) => {
        const [dark, light] = [luminance(one), luminance(other)].sort((a, b) => a - b);
        return (light + 0.05) / (dark + 0.05);
      };
      const canvas = document.createElement('p');
      canvas.style.background = 'Canvas';
      document.body.append(canvas);
      const page = getComputedStyle(canvas).backgroundColor;
      canvas.remove();
      const backgroundOf = (element) => {
        const color = element ? getComputedStyle(element).backgroundColor : page;
        return color === 'rgba(0, 0, 0, 0)' ? backgroundOf(element.parentElement) : color;
      };
      const tooWeak = [];
      const check = (what, element, one, other, least) => {
        if (contrast(one, other) < least) tooWeak.push(`${what} of ${element.outerHTML.slice(0, 80)}: ${one} on ${other}`);
      };
      for (const element of document.querySelectorAll('main *')) {
        check('text', element, getComputedStyle(element).color, backgroundOf(element), 4.5);
        if (element.placeholder) check('placeholder', element, getComputedStyle(element, '::placeholder').color, backgroundOf(element), 4.5);
        if (!element.matches('input, select, button')) continue;
        const { borderTopColor } = getComputedStyle(element);
        check('edge', element, borderTopColor, page, 3);
        element.focus();
        const { outlineColor, outlineStyle } = getComputedStyle(element);
        check('focus ring', element, outlineStyle === 'none' ? page : outlineColor, page, 3);
      }
      return { page: luminance(page), tooWeak };
    });
    expect(tooWeak).toEqual([]);
    if (colorScheme === 'dark') expect(page).toBeLessThan(0.05);
    else expect(page).toBeGreaterThan(0.9);
  });
}

test('SET-1: an invalid stored value shows as the default, and the others as they are stored', async ({ options }) => {
  await options.evaluate(() => chrome.storage.sync.set({ position: 'moon', defaultWidth: -5, engines: 'none', modifier: 'alt', dim: false }));
  await options.reload();
  await expect(options.getByLabel('Position')).toHaveValue('pointer');
  await expect(options.getByLabel('Default width')).toHaveValue('900');
  await expect(options.getByRole('group', { name: 'Engine 1' }).getByLabel('Name')).toHaveValue('Google');
  await expect(options.getByRole('combobox', { name: 'Modifier' })).toHaveValue('alt');
  await expect(options.getByLabel('Dim the source page')).not.toBeChecked();
});

test('SET-1: a screen reader is told of errors, and of changes away from the focus', async ({ options }) => {
  const told = (text) => expect(options.getByRole('status').filter({ hasText: text })).toHaveCount(1);
  const pin = options.getByRole('group', { name: 'Pin or unpin a popup' });
  await pin.getByRole('textbox').press('p');
  await told('A hotkey needs Ctrl, Alt or Meta, or is a function key.');
  await pin.getByRole('textbox').press('Alt+P');
  await told('Alt+P is already the hotkey for “Turn a page into a popup and back”.');
  await pin.getByRole('textbox').press('Alt+Y');
  await told('The hotkey for “Pin or unpin a popup” is now Alt+Y.');
  await pin.getByRole('button', { name: 'Clear' }).press('Enter');
  await told('“Pin or unpin a popup” has no hotkey now.');
  await pin.getByRole('button', { name: 'Reset' }).press('Enter');
  await told('The hotkey for “Pin or unpin a popup” is now Alt+K.');

  const site = options.getByLabel('Site', { exact: true });
  await site.fill('two words');
  await site.press('Enter');
  await told('“two words” is not a hostname, such as example.com.');
  await site.fill('example.com');
  await site.press('Enter');
  await told('example.com is blocked.');

  const engine = options.getByRole('group', { name: 'Engine 1' });
  await engine.getByLabel('Name').fill('');
  await engine.getByLabel('Name').press('Tab');
  await told('Engine 1 is not saved: it needs a name.');
  await options.getByRole('button', { name: 'Clear remembered sizes' }).press('Enter');
  await told('Remembered sizes cleared.');

  // The browser itself tells what is wrong with a number.
  const width = options.getByLabel('Default width');
  await width.fill('12');
  await width.press('Tab');
  const session = await options.context().newCDPSession(options);
  await expect.poll(async () => (await session.send('Accessibility.getFullAXTree')).nodes
    .filter(({ role }) => role?.value === 'alert').map(({ name }) => name.value.trim())).toEqual([await width.evaluate((input) => input.validationMessage)]);
  await options.keyboard.press('Tab');
  await expect(options.getByLabel('Default height')).toBeFocused();
});

test('SET-1: an option that the browser refuses to store goes back to the stored value, and the page says so', async ({ options }) => {
  const refused = options.getByRole('status').filter({ hasText: 'The change is not saved' });
  // The browser refuses more than 120 writes in a minute.
  await options.evaluate(async () => {
    for (;;) if (await chrome.storage.sync.set({ dim: true }).then(() => false, () => true)) return;
  });
  const dim = options.getByLabel('Dim the source page');
  await dim.click();
  await expect(refused).toBeInViewport();
  await expect(dim).toBeChecked();

  const pin = options.getByRole('group', { name: 'Pin or unpin a popup' });
  await pin.getByRole('button', { name: 'Clear' }).click();
  await expect(pin.getByRole('textbox')).toHaveValue('Alt+K');
  await expect(refused).toHaveCount(1);
  await expect(options.getByText('has no hotkey now')).toHaveCount(0);
});

test('SET-1: a held Enter presses a button once', async ({ options }) => {
  await options.evaluate(() => {
    window.writes = 0;
    const set = chrome.storage.sync.set.bind(chrome.storage.sync);
    chrome.storage.sync.set = (values) => { window.writes++; return set(values); };
  });
  const pin = options.getByRole('group', { name: 'Pin or unpin a popup' });
  for (const name of ['Clear', 'Reset']) {
    await pin.getByRole('button', { name }).focus();
    for (let repeats = 0; repeats < 5; repeats++) await options.keyboard.down('Enter');
    await options.keyboard.up('Enter');
  }
  expect(await options.evaluate(() => window.writes)).toBe(2);
});
