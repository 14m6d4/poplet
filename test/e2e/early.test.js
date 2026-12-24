// Temporary: what happens to a hotkey pressed right after a page has loaded.
const { test, windows } = require('./fixtures.js');

for (let round = 0; round < 800; round += 1) {
  test(`early hotkey ${round}`, async ({ page, site, worker }) => {
    await worker.evaluate(() => {
      globalThis.notes = [];
      self.addEventListener('unhandledrejection', ({ reason }) => notes.push(String(reason)));
      chrome.runtime.onMessage.addListener(({ type }) => { notes.push(type); });
    });
    await page.goto(`${site}/form.html`);
    await windows(worker);
    await page.keyboard.press('Alt+P');
    const { keys, settings, load, now } = await page.evaluate(() => ({
      keys, now: performance.now(), load: performance.timing.loadEventEnd - performance.timing.navigationStart, settings: document.documentElement.dataset.settings,
    }));
    let types;
    for (let i = 0; i < 30 && types !== 'popup'; i += 1) {
      types = (await windows(worker)).map(({ type }) => type).join();
      await page.waitForTimeout(50);
    }
    const later = await page.evaluate(() => document.documentElement.dataset.settings);
    const slack = Math.round((load - (later ?? NaN)) / 10) * 10;
    console.log('EARLY', types === 'popup' ? `ok, settings ${slack} ms before load` : `LOST ${JSON.stringify({ types, keys, settings, later, load, now, notes: await worker.evaluate(() => notes) })}`);
  });
}
