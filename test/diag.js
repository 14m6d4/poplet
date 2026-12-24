// Temporary: does maximizing promote under real window managers? Usage: node test/diag.js <label> [browser args]
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require('@playwright/test');

const [label, ...extra] = process.argv.slice(2);
const extension = path.join(__dirname, '../extension');
const log = (...parts) => console.log(`[${label}]`, ...parts);

async function main() {
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: label === 'headless', viewport: null,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--screen-info={1920x1080}', ...extra],
  });
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  await worker.evaluate(() => {
    globalThis.events = [];
    chrome.windows.onBoundsChanged.addListener(({ state, left, top, width, height }) => events.push([state, left, top, width, height].join(' ')));
  });
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  const open = async () => {
    const id = await worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ windowType: 'normal' });
      await openPopup({ url: 'data:text/html,<title>DIAGPOPUP</title>' }, 'link', tab);
      return (await chrome.windows.getAll({ windowTypes: ['popup'] }))[0].id;
    });
    await wait(1500);
    await worker.evaluate(() => events.splice(0));
    return id;
  };
  const report = async (title, id, expected) => {
    await wait(1500);
    const [state, type, seen] = await worker.evaluate(async (id) => {
      const popup = await chrome.windows.get(id).catch(() => undefined);
      return [popup ? popup.state : 'gone', popup?.type, events.splice(0)];
    }, id);
    const promoted = state === 'gone';
    log(promoted === expected ? 'PASS' : 'FAIL', title, 'promoted', promoted, state, type, JSON.stringify(seen));
    // wmctrl picks a window by its title, so a promoted tab must not lend it to the normal window.
    if (promoted) await worker.evaluate(async () => chrome.tabs.remove((await chrome.tabs.query({ windowType: 'normal' })).filter((tab) => tab.url.startsWith('data:')).map((tab) => tab.id)));
  };
  const update = (id, change) => worker.evaluate(([id, change]) => chrome.windows.update(id, change), [id, change]);

  for (const round of [1, 2, 3]) {
    const id = await open();
    const [{ workArea }] = await worker.evaluate(() => chrome.system.display.getInfo());
    await update(id, workArea);
    await report('resize to the work area ' + round, id, false);
    await update(id, { left: 100, top: 100, width: 700, height: 500 });
    await report('smaller ' + round, id, false);
    await update(id, { state: 'maximized' });
    await report('maximize by API ' + round, id, true);
    if (!label.startsWith('x11')) continue;
    const other = await open();
    execFileSync('wmctrl', ['-r', 'DIAGPOPUP', '-b', 'add,maximized_vert,maximized_horz']);
    await report('maximize by window manager ' + round, other, true);
  }
  await context.close();
}

setTimeout(() => { log('timed out'); process.exit(1); }, 90000).unref();
main().catch((error) => { log('ERROR', String(error).slice(0, 1500)); process.exit(1); });
