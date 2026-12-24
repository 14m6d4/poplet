const { test, expect, ready, searches, useEngines } = require('./fixtures.js');

const engine = (options, number) => options.getByRole('group', { name: `Engine ${number}` });
const nameOf = (options, number) => engine(options, number).getByRole('textbox', { name: 'Name' });
const urlOf = (options, number) => engine(options, number).getByRole('textbox', { name: 'URL' });
const button = (options, number, name) => engine(options, number).getByRole('button', { name });
const add = (options) => options.getByRole('button', { name: 'Add engine' });
const message = (options) => options.locator('#engine-message');
const stored = (options) => options.evaluate(async () => (await chrome.storage.sync.get()).engines);
// The names on the page, in their order.
const names = (options) => options.getByRole('textbox', { name: 'Name' }).evaluateAll((inputs) => inputs.map((input) => input.value));
const storedNames = async (options) => (await stored(options))?.map(({ name }) => name);

test('ENG-1, SET-1: the options page lists the two default engines', async ({ options }) => {
  await expect.poll(() => names(options)).toEqual(['Google', 'Google Translate']);
  await expect(urlOf(options, 1)).toHaveValue('https://www.google.com/search?q=%s');
  await expect(urlOf(options, 2)).toHaveValue('https://translate.google.com/?sl=auto&text=%s&op=translate');
});

test('ENG-1, SET-1: an engine that is added, edited and moved to the top is the one Alt+S uses', async ({ page, options, site, worker }) => {
  await useEngines(worker, site);
  await page.goto(`${site}/text.html`);
  await expect.poll(() => names(options)).toEqual(['First', 'Second']);

  await add(options).click();
  await expect(nameOf(options, 3)).toBeFocused();
  await nameOf(options, 3).fill('  Third  ');
  await urlOf(options, 3).fill(`${site}/third?q=%s`);
  await urlOf(options, 3).press('Tab');
  await expect.poll(() => storedNames(options)).toEqual(['First', 'Second', 'Third']);

  await urlOf(options, 3).fill(`${site}/edited?q=%s`);
  await urlOf(options, 3).press('Enter');
  await button(options, 3, 'Move up').click();
  await button(options, 2, 'Move up').click();
  await expect(button(options, 1, 'Move up')).toBeFocused();
  await expect.poll(() => storedNames(options)).toEqual(['Third', 'First', 'Second']);
  await button(options, 2, 'Move down').click();
  await expect.poll(() => storedNames(options)).toEqual(['Third', 'Second', 'First']);
  // Past the end there is nowhere to go.
  await button(options, 3, 'Move down').click();
  await button(options, 1, 'Move up').click();
  await expect.poll(() => storedNames(options)).toEqual(['Third', 'Second', 'First']);

  await page.bringToFront();
  await page.locator('#input').selectText();
  await page.keyboard.press('Alt+S');
  await expect.poll(() => searches(worker)).toEqual([['/edited', 'words in an input']]);

  await options.reload();
  await expect.poll(() => names(options)).toEqual(['Third', 'Second', 'First']); // trimmed
});

test('ENG-1, SET-1: an engine can be removed with the keyboard, the last one too', async ({ options }) => {
  await button(options, 1, 'Remove').press('Enter');
  await expect.poll(() => storedNames(options)).toEqual(['Google Translate']);
  await expect(message(options)).toBeEmpty();
  await expect(button(options, 1, 'Remove')).toBeFocused();
  await button(options, 1, 'Remove').press('Enter');
  await expect.poll(() => storedNames(options)).toEqual([]);
  await expect(add(options)).toBeFocused();
  await expect(message(options)).toHaveText('With no engine, selected text cannot be searched.');
  await options.reload();
  await ready(options);
  await expect(add(options)).toBeVisible();
  expect(await names(options)).toEqual([]);
});

test('ENG-1: an engine without a name, without %s or with a URL that is not HTTP(S) is not saved, and the page says why', async ({ options, site, worker }) => {
  await useEngines(worker, site, ['Kept']);
  await expect.poll(() => names(options)).toEqual(['Kept']);
  const kept = await stored(options);

  await add(options).click();
  await nameOf(options, 2).fill('New');
  await nameOf(options, 2).press('Tab');
  await expect(message(options)).toHaveText('Engine 2 is not saved: its URL needs %s where the text goes.');
  expect(await stored(options)).toEqual(kept);

  await urlOf(options, 2).fill('ftp://example.com/%s');
  await urlOf(options, 2).press('Tab');
  await expect(message(options)).toHaveText('Engine 2 is not saved: its URL must start with http:// or https://.');
  expect(await stored(options)).toEqual(kept);

  await urlOf(options, 2).fill('https://%s.example.com/');
  await urlOf(options, 2).press('Tab');
  await expect(message(options)).toHaveText('Engine 2 is not saved: its URL needs a valid address, such as https://example.com/, before %s.');
  expect(await stored(options)).toEqual(kept);

  await nameOf(options, 2).fill(' ');
  await urlOf(options, 2).fill('https://example.com/%s');
  await urlOf(options, 2).press('Tab');
  await expect(message(options)).toHaveText('Engine 2 is not saved: it needs a name.');
  expect(await stored(options)).toEqual(kept);

  // A saved engine that is being broken stays as it was, and does not hold the others back.
  await urlOf(options, 1).fill('https://example.com/no-place');
  await urlOf(options, 1).press('Tab');
  await nameOf(options, 2).fill('New');
  await nameOf(options, 2).press('Tab');
  await expect(message(options)).toHaveText('Engine 1 is not saved: its URL needs %s where the text goes.');
  await expect.poll(() => stored(options)).toEqual([...kept, { name: 'New', url: 'https://example.com/%s' }]);
  await expect(urlOf(options, 1)).toHaveValue('https://example.com/no-place');

  await urlOf(options, 1).fill(kept[0].url);
  await urlOf(options, 1).press('Tab');
  await expect(message(options)).toBeEmpty();
});

test('ENG-1, SET-1: a list too long for synced settings is not saved, and the page says so', async ({ options }) => {
  await urlOf(options, 1).fill(`https://example.com/?${'x'.repeat(9000)}=%s`);
  await urlOf(options, 1).press('Tab');
  await expect(message(options)).toContainText('The engines are not saved');
  await expect(message(options)).toContainText('quota');
  expect(await stored(options)).toBeUndefined();

  await urlOf(options, 1).fill('https://example.com/?q=%s');
  await urlOf(options, 1).press('Tab');
  await expect(message(options)).toBeEmpty();
  await expect.poll(async () => (await stored(options))?.[0].url).toBe('https://example.com/?q=%s');
});

test('SET-1, ENG-1: engines that change elsewhere show up, and a change of another option keeps what is being typed', async ({ options, site, worker }) => {
  await add(options).click();
  await nameOf(options, 3).fill('Half typed');
  await worker.evaluate(() => chrome.storage.sync.set({ dim: false }));
  await expect(options.getByLabel('Dim the source page')).not.toBeChecked();
  await expect(nameOf(options, 3)).toHaveValue('Half typed');

  await useEngines(worker, site, ['Synced']);
  await expect.poll(() => names(options)).toEqual(['Synced']);
});
