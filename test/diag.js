// Temporary: logs how the browser reports maximizing. Usage: node test/diag.js <label> [browser args]
const path = require('node:path');
const { execSync } = require('node:child_process');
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
  log('version', context.browser()?.version());
  if (process.platform === 'win32') await worker.evaluate(() => { const area = { left: 0, top: 0, width: 1920, height: 1080 }; chrome.system.display.getInfo = async () => [{ bounds: area, workArea: area }]; });
  const popup = await worker.evaluate(async () => {
    await chrome.storage.sync.set({ promoteOnMaximize: false });
    globalThis.lines = [];
    globalThis.pick = (w) => w && [w.state, w.left, w.top, w.width, w.height].join(' ');
    globalThis.say = (text) => lines.push(`${(performance.now() - globalThis.start).toFixed(1)} ${text}`);
    globalThis.start = performance.now();
    chrome.windows.onBoundsChanged.addListener(async (w) => {
      say(`EVENT ${w.id} ${pick(w)}`);
      say(`  get-in-listener ${w.id} ${pick(await chrome.windows.get(w.id).catch(() => null))}`);
    });
    chrome.windows.onFocusChanged.addListener((id) => say(`FOCUS ${id}`));
    const w = await chrome.windows.create({ type: 'popup', url: 'data:text/html,<title>DIAGPOPUP</title>', left: 200, top: 100, width: 700, height: 500 });
    await new Promise((done) => setTimeout(done, 1500));
    return w.id;
  });
  const flush = async (title) => log(title + '\n    ' + (await worker.evaluate(() => lines.splice(0))).join('\n    '));
  log('displays', JSON.stringify(await worker.evaluate(async () => (await chrome.system.display.getInfo()).map(({ bounds, workArea }) => ({ bounds, workArea })))));
  await flush('opened ' + popup);

  const step = async (title, update, command) => {
    const sampling = worker.evaluate(async ([id, update]) => {
      globalThis.start = performance.now();
      if (update) chrome.windows.update(id, update).then((w) => say(`update resolved ${pick(w)}`), (error) => say(`update failed ${error.message}`));
      let last;
      for (const at of [0, 5, 10, 20, 35, 50, 75, 100, 150, 200, 300, 400, 500, 750, 1000, 1500, 2000]) {
        await new Promise((done) => setTimeout(done, Math.max(0, at - (performance.now() - start))));
        const now = pick(await chrome.windows.get(id));
        if (now !== last) say(`get ${now}`);
        last = now;
      }
      say(`final ${last}`);
    }, [popup, update]);
    if (command) {
      try { log(command, execSync(command + ' 2>&1', { encoding: 'utf8' }).trim()); } catch (error) { log(command, 'failed', String(error.stdout).trim()); }
    }
    await sampling;
    await flush(title);
  };

  for (const round of [1, 2]) {
    await step(`API maximize ${round}`, { state: 'maximized' });
    await step(`API restore ${round}`, { state: 'normal' });
  }
  if (label.startsWith('x11')) {
    await step('wmctrl list', null, 'wmctrl -m; wmctrl -lG');
    for (const round of [1, 2]) {
      await step(`WM maximize ${round}`, null, 'wmctrl -r DIAGPOPUP -b add,maximized_vert,maximized_horz');
      await step(`WM restore ${round}`, null, 'wmctrl -r DIAGPOPUP -b remove,maximized_vert,maximized_horz');
    }
  }
  const area = await worker.evaluate(async () => (await chrome.system.display.getInfo())[0].workArea);
  await step('resize to the work area', area);
  await step('maximize from the work area', { state: 'maximized' });
  await step('restore to the work area', { state: 'normal' });
  await step('smaller', { left: 200, top: 100, width: 700, height: 500 });
  await step('fullscreen', { state: 'fullscreen' });
  await step('leave fullscreen', { state: 'normal' });
  await context.close();
}

setTimeout(() => { log('timed out'); process.exit(1); }, 90000).unref();
main().catch((error) => { log('ERROR', String(error).slice(0, 1500)); process.exit(1); });
