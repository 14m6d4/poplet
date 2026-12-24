const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test: base, expect, chromium } = require('@playwright/test');

const extensionPath = path.join(__dirname, '../../extension');
const pagesPath = path.join(__dirname, 'pages');

// Tests run headless. HEADED=1 runs them in visible windows, where focus events are the real ones;
// use --workers=1 with it, because only one window at a time can have the focus.
const headed = Boolean(process.env.HEADED);

// Headless Chromium on Windows crashes in chrome.system.display.getInfo, so there the tests load a
// copy of the extension whose service worker answers that one call itself. Nothing else differs.
function copyWithDisplay() {
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'poplet-test-'));
  fs.cpSync(extensionPath, copy, { recursive: true });
  const manifestPath = path.join(copy, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const screen = { left: 0, top: 0, width: 1920, height: 1080 };
  fs.writeFileSync(path.join(copy, 'test-worker.js'), `
    chrome.system.display.getInfo = async () => [${JSON.stringify({ isPrimary: true, bounds: screen, workArea: screen })}];
    importScripts('${manifest.background.service_worker}');
  `);
  manifest.background.service_worker = 'test-worker.js';
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  return copy;
}

const test = base.extend({
  // Serves test/e2e/pages; any other path answers with a page titled after it.
  site: [async ({}, use) => {
    const server = http.createServer((request, response) => {
      const { pathname } = new URL(request.url, 'http://localhost');
      const file = path.join(pagesPath, path.basename(pathname));
      const exists = pathname !== '/' && fs.existsSync(file);
      response.setHeader('content-type', pathname.endsWith('.svg') ? 'image/svg+xml' : 'text/html');
      response.end(exists ? fs.readFileSync(file) : `<!doctype html><title>${pathname}</title><h1>${pathname}</h1>`);
    });
    await new Promise((resolve) => server.listen(0, resolve));
    await use(`http://localhost:${server.address().port}`);
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }, { scope: 'worker' }],

  extension: [async ({}, use) => {
    if (headed || process.platform !== 'win32') return use(extensionPath);
    const copy = copyWithDisplay();
    await use(copy);
    fs.rmSync(copy, { recursive: true, force: true });
  }, { scope: 'worker' }],

  context: async ({ extension }, use) => {
    const context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      headless: !headed,
      viewport: null, // a fixed viewport would resize the popups
      // Silent either way, but a tab only counts as playing audio without --mute-audio.
      ignoreDefaultArgs: ['--mute-audio'],
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--screen-info={1920x1080}', '--disable-audio-output'],
    });
    await use(context);
    await context.close();
  },

  page: async ({ context }, use) => {
    await use(context.pages()[0]);
  },

  // The extension's service worker. evaluate() on it can call any chrome.* API.
  worker: async ({ context }, use) => {
    await use(context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker'));
  },

  // Stops the service worker the way the browser does after 30 idle seconds.
  stopWorker: async ({ context, worker }, use) => {
    await use(async () => {
      const session = await context.newCDPSession(context.pages()[0]);
      const versions = new Map();
      let changed = () => {};
      session.on('ServiceWorker.workerVersionUpdated', (event) => {
        for (const version of event.versions) versions.set(version.versionId, version);
        changed();
      });
      const until = async (condition) => {
        while (!condition()) await new Promise((resolve) => { changed = resolve; });
      };
      const ours = () => [...versions.values()].find((version) => version.scriptURL === worker.url());
      await session.send('ServiceWorker.enable');
      await until(ours);
      await session.send('ServiceWorker.stopWorker', { versionId: ours().versionId });
      await until(() => ours().runningStatus === 'stopped');
      await session.detach();
    });
  },

  options: async ({ context, worker }, use) => {
    const options = await context.newPage();
    await options.goto(new URL('options.html', worker.url()).href);
    await use(options);
  },
});

// Every browser window with the URL it shows. Any page of the extension can stand in for the worker.
function windows(worker) {
  return worker.evaluate(async () => (await chrome.windows.getAll({ populate: true }))
    .map(({ id, type, incognito, left, top, width, height, tabs }) => ({ id, type, incognito, left, top, width, height, url: tabs[0]?.pendingUrl || tabs[0]?.url })));
}

async function popups(worker) {
  return (await windows(worker)).filter((window) => window.type === 'popup');
}

// Gives a window the focus. Headless Chromium changes the focused window without reporting it, so
// there the event is sent to the extension's own listeners.
function focusWindow(worker, id) {
  return worker.evaluate(async ([windowId, silent]) => {
    await chrome.windows.update(windowId, { focused: true });
    if (silent) chrome.windows.onFocusChanged.dispatch(windowId);
  }, [id, !headed]);
}

// Opens a link popup with a Shift+click in the page, waits until it is on record, and gives its
// Playwright page and its window id.
async function openLinkPopup(page, worker, url) {
  const before = await popupIds(worker);
  const opened = page.context().waitForEvent('page');
  await page.evaluate((href) => {
    const link = Object.assign(document.createElement('a'), { id: 'opens-popup', href, textContent: 'Open' });
    document.getElementById(link.id)?.remove();
    document.body.prepend(link);
  }, url);
  await page.click('#opens-popup', { modifiers: ['Shift'] });
  const popup = await opened;
  await popup.waitForURL(url);
  await expect.poll(async () => (await popupIds(worker)).length).toBe(before.length + 1);
  return { popup, id: (await popupIds(worker)).find((id) => !before.includes(id)) };
}

// Adds an iframe that shows frame.html to a page and gives its content. Playwright now and then waits
// forever for an iframe that is there when a popup opens, so popup.html has none.
async function addFrame(page, { origin = '', sandbox } = {}) {
  await page.evaluate(([src, flags]) => {
    const frame = document.createElement('iframe');
    if (flags !== undefined) frame.setAttribute('sandbox', flags);
    frame.src = src;
    document.body.prepend(frame);
  }, [`${origin}/frame.html`, sandbox]);
  const frame = page.frameLocator('iframe');
  await frame.locator('#blank').waitFor();
  // Chromium drops input to a cross-origin iframe that moved within the last half second.
  await page.waitForTimeout(600);
  return frame;
}

// The window ids of Poplet's own popups.
function popupIds(worker) {
  return worker.evaluate(async () => Object.keys((await chrome.storage.session.get({ popups: {} })).popups).map(Number));
}

module.exports = { test, expect, windows, popups, focusWindow, openLinkPopup, popupIds, addFrame };
