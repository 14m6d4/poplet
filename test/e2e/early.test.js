// Temporary: what happens to a hotkey pressed right after a page has loaded.
const { test, windows, ready } = require('./fixtures.js');

for (let round = 0; round < 300; round += 1) {
  const wait = round % 2 === 1;
  test(`early hotkey ${round}`, async ({ page, site, worker }) => {
    await page.goto(`${site}/form.html`);
    if (wait) await ready(page);
    else await windows(worker);
    await page.keyboard.press('Alt+P');
    const keys = await page.evaluate(() => keys);
    await page.waitForTimeout(700);
    console.log('EARLY', wait ? 'ready' : 'at once', (await windows(worker)).map(({ type }) => type).join(), JSON.stringify(keys));
  });
}
