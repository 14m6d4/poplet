const fs = require('node:fs');
const { test, expect } = require('./fixtures.js');

const stored = (options) => options.evaluate(() => chrome.storage.sync.get());
const choose = (options, text) => options.getByLabel('Import settings')
  .setInputFiles({ name: 'settings.json', mimeType: 'application/json', buffer: Buffer.from(text) });
const told = (options, text) => expect(options.locator('#file-message')).toHaveText(text);

test('SET-4: an exported file brings all settings back, and leaves the sizes of sites out', async ({ options }) => {
  await options.evaluate(() => chrome.storage.local.set({ siteSizes: { 'a.test': { width: 500, height: 500 } } }));
  await options.getByLabel('Dim the source page').uncheck();
  await options.getByLabel('Site', { exact: true }).fill('example.com');
  await options.getByLabel('Site', { exact: true }).press('Enter');
  // Exported at once, before a number is stored by itself.
  await options.getByLabel('Default width').fill('800');
  const download = options.waitForEvent('download');
  await options.getByRole('button', { name: 'Export settings' }).click();
  expect((await download).suggestedFilename()).toBe('poplet-settings.json');
  const text = fs.readFileSync(await (await download).path(), 'utf8');
  expect(text).not.toContain('a.test');

  await options.evaluate(() => chrome.storage.sync.clear());
  await expect(options.getByLabel('Default width')).toHaveValue('1200');
  await choose(options, text);
  await told(options, 'Settings imported.');
  await expect(options.getByLabel('Default width')).toHaveValue('800');
  await expect(options.getByLabel('Dim the source page')).not.toBeChecked();
  await expect(options.locator('#sites')).toContainText('example.com');
  expect(await stored(options)).toEqual(JSON.parse(text));
});

test('SET-4: a setting that the file misses or has no valid value for stays as it is, and the page names the second kind', async ({ options }) => {
  await options.evaluate(() => chrome.storage.sync.set({ defaultWidth: 800, defaultHeight: 700 }));
  await choose(options, JSON.stringify({ dim: false, defaultWidth: 'wide' }));
  await told(options, 'Settings imported, except those without a valid value: defaultWidth.');
  expect(await stored(options)).toEqual({ dim: false, defaultWidth: 800, defaultHeight: 700 });
});

test('SET-4, KEY-1: a file of something else, or one that gives two actions the same hotkey, changes nothing', async ({ options }) => {
  await choose(options, 'not JSON');
  await told(options, 'Nothing is imported: this is not a file with settings of Poplet.');
  // Alt+S is the hotkey of the search, which this file does not have.
  await choose(options, JSON.stringify({ dim: false, hotkeyPin: 'Alt+S' }));
  await told(options, 'Nothing is imported: two actions would have the hotkey Alt+S.');
  expect(await stored(options)).toEqual({});
});
