const { test, expect, windows, popups } = require('./fixtures.js');

test.beforeEach(async ({ page, site, worker }) => {
  await page.goto(`${site}/form.html`);
});

test('OPEN-3, ACT-1: toggling a page there and back keeps its form input and JavaScript state', async ({ context, page, site, worker }) => {
  const other = await context.newPage(); // keeps the source window open
  const [source] = await windows(worker);
  await page.fill('#text', 'half a sentence');
  await page.evaluate(() => { window.state = { count: 7 }; });
  await page.bringToFront();

  await page.keyboard.press('Alt+P');
  await expect.poll(() => popups(worker)).toMatchObject([{ url: `${site}/form.html` }]);
  expect(await windows(worker)).toHaveLength(2);
  expect(await page.evaluate(() => [document.getElementById('text').value, state.count])).toEqual(['half a sentence', 7]);

  await page.keyboard.press('Alt+P');
  await expect.poll(() => popups(worker)).toEqual([]);
  expect(await page.evaluate(() => [document.getElementById('text').value, state.count])).toEqual(['half a sentence', 7]);
  await expect.poll(() => activeTab(worker, source.id)).toBe(`${site}/form.html`);
  await other.close();
});

function activeTab(worker, windowId) {
  return worker.evaluate(async (id) => (await chrome.tabs.query({ windowId: id, active: true }))[0]?.url, windowId);
}
