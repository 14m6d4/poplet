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

// With a new profile, Chromium on Windows signs in with a blank password to see if the account has one. Windows
// counts each as a failed sign-in, and locks the user out after a few. This profile says that was checked already.
// Every browser a test or a script starts on Windows needs it.
function newProfile() {
  if (process.platform !== 'win32') return '';
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'poplet-profile-'));
  fs.writeFileSync(path.join(profile, 'Local State'), JSON.stringify({
    password_manager: { os_password_blank: false, os_password_last_changed: '9000000000000000000' },
  }));
  return profile;
}

const test = base.extend({
  // Serves test/e2e/pages; any other path answers with a page titled after it. The title of /slow-title comes late, and
  // so does all of /slow-page and /slow-file. /endless-page never comes. The files are downloads.
  site: [async ({}, use) => {
    const server = http.createServer((request, response) => {
      const { pathname } = new URL(request.url, 'http://localhost');
      const file = path.join(pagesPath, path.basename(pathname));
      const exists = pathname !== '/' && fs.existsSync(file);
      response.setHeader('content-type', { '.svg': 'image/svg+xml', '.pdf': 'application/pdf' }[path.extname(pathname)] ?? 'text/html');
      if (pathname === '/slow-title') {
        response.write('<!doctype html><meta charset="utf-8"><script>window.early = 1</script>');
        return setTimeout(() => response.end('<title>Slow</title><h1>Slow</h1>'), 500);
      }
      if (pathname.endsWith('file')) response.setHeader('content-disposition', 'attachment; filename="file.txt"');
      if (pathname === '/endless-page') return;
      if (pathname === '/slow-page' || pathname === '/slow-file') return setTimeout(() => response.end(`<title>${pathname}</title>`), 700);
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
    const profile = newProfile();
    const context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium',
      headless: !headed,
      viewport: null, // a fixed viewport would resize the popups
      // Going back works as it does for a user. Silent either way, but a tab only counts as playing audio
      // without --mute-audio.
      ignoreDefaultArgs: ['--disable-back-forward-cache', '--mute-audio'],
      // Sizes and positions come back up to 1 px off at another scale.
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--screen-info={1920x1080}', '--disable-audio-output', '--force-device-scale-factor=1'],
    });
    await use(context);
    await context.close();
    if (profile) fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  },

  page: async ({ context }, use) => {
    const page = context.pages()[0];
    for (const name of ['goto', 'reload', 'bringToFront']) {
      const load = page[name].bind(page);
      page[name] = async (...args) => {
        const response = await load(...args);
        await ready(page);
        return response;
      };
    }
    await use(page);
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
    // The page fills in every setting at once, a moment after it has loaded. Only a test is fast enough to be earlier.
    const filledIn = () => expect(options.getByLabel('Default width')).not.toHaveValue('');
    const reload = options.reload.bind(options);
    options.reload = async (...args) => {
      const response = await reload(...args);
      await filledIn();
      return response;
    };
    await options.goto(new URL('options.html', worker.url()).href);
    await filledIn();
    await use(options);
  },

  // Allows Poplet in incognito. The worker of the test is gone after that: use the options page in its place.
  allowIncognito: async ({ page, options, worker }, use) => {
    await use(async () => {
      // Allowing incognito restarts the extension, so call chrome.* from its options page afterwards.
      // Without developer mode the restart would leave an unpacked extension disabled.
      const optionsUrl = options.url();
      await options.goto('chrome://extensions');
      await options.evaluate(async (extensionId) => {
        await chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true });
        await chrome.developerPrivate.updateExtensionConfiguration({ extensionId, incognitoAccess: true });
      }, new URL(worker.url()).host);
      await page.goto('about:blank');
      await expect(async () => { await options.goto(optionsUrl); }).toPass();
    });
  },

  // Allows Poplet in incognito, opens links.html there and Shift+clicks its link.
  clickInIncognito: async ({ allowIncognito, context, options, site }, use) => {
    await use(async () => {
      await allowIncognito();
      await options.evaluate((url) => chrome.windows.create({ incognito: true, url }), `${site}/links.html`);

      // Playwright does not attach to incognito windows, so click through the protocol.
      const browser = await context.browser().newBrowserCDPSession();
      const find = async () => (await browser.send('Target.getTargets')).targetInfos.find((target) => target.title === 'Links');
      await expect.poll(async () => Boolean(await find())).toBe(true);
      const { sessionId } = await browser.send('Target.attachToTarget', { targetId: (await find()).targetId, flatten: false });
      let next = 0;
      const send = (method, params) => new Promise((resolve) => {
        const message = { id: ++next, method, params };
        browser.on('Target.receivedMessageFromTarget', function listener(event) {
          const reply = JSON.parse(event.message);
          if (event.sessionId !== sessionId || reply.id !== message.id) return;
          browser.off('Target.receivedMessageFromTarget', listener);
          resolve(reply.result);
        });
        browser.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify(message) });
      });
      const { result } = await send('Runtime.evaluate', { returnByValue: true, expression: '(({ x, y, width, height }) => ({ x: x + width / 2, y: y + height / 2 }))(document.getElementById("link").getBoundingClientRect())' });
      for (const type of ['mousePressed', 'mouseReleased']) {
        await send('Input.dispatchMouseEvent', { type, ...result.value, button: 'left', clickCount: 1, modifiers: 8 });
      }
    });
  },

  // A link popup opened from an incognito window. Use the options page instead of the worker with it.
  incognitoPopup: async ({ clickInIncognito, options }, use) => {
    await clickInIncognito();
    await expect.poll(() => options.evaluate(async () => Object.keys((await chrome.storage.session.get('popups')).popups ?? {}))).toHaveLength(1);
    await use((await popups(options))[0]);
  },
});

// Every browser window with the URL it shows, which is none while its tab is being moved. Any page of the extension can stand in for the worker.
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

// Two engines that search the test site, so that no test asks a real one.
function useEngines(worker, site, names = ['First', 'Second']) {
  const engines = names.map((name) => ({ name, url: `${site}/${name.toLowerCase()}?q=%s` }));
  return worker.evaluate((stored) => chrome.storage.sync.set({ engines: stored }), engines);
}

// What each popup searches for, and where: [['/first', 'words'], ...].
async function searches(worker) {
  return (await popups(worker)).map(({ url }) => [new URL(url).pathname, new URL(url).searchParams.get('q')]);
}

// Clicks an item of the context menu, which no test can do by hand. The info is what the browser tells
// about the link, image or selection under the pointer.
function clickMenu(worker, menuItemId, windowId, info = {}) {
  return worker.evaluate(async ([item, id, about]) => {
    const [tab] = await chrome.tabs.query({ windowId: id, active: true });
    chrome.contextMenus.onClicked.dispatch({ menuItemId: item, ...about }, tab);
  }, [menuItemId, windowId, info]);
}

// What the toolbar icon says on the active tab of the first window.
async function icon(worker) {
  const [{ id }] = await windows(worker);
  return worker.evaluate(async (windowId) => {
    const [tab] = await chrome.tabs.query({ windowId, active: true });
    return { badge: await chrome.action.getBadgeText({ tabId: tab.id }), title: await chrome.action.getTitle({ tabId: tab.id }) };
  }, id);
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
  const id = await newPopupId(worker, before);
  await ready(popup, { inPopup: true });
  return { popup, id };
}

// Closes a popup with Esc. Its page can be gone before the key has answered; the test checks that the popup is.
async function closeWithEsc(popup) {
  await popup.keyboard.down('Escape').catch(() => {});
}

// The id of the popup that came on record. It is not counted, because one that has just closed can still be in `before`.
async function newPopupId(worker, before) {
  let id;
  await expect.poll(async () => { id = (await popupIds(worker)).find((id) => !before.includes(id)); return id; }).toBeTruthy();
  return id;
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

// The point 8 px inside the top left of an element, where the mouse can press it.
async function pointOn(locator) {
  await locator.scrollIntoViewIfNeeded();
  // Chromium drops input to a cross-origin iframe that moved within the last half second.
  await locator.page().waitForTimeout(600);
  const { x, y } = await locator.boundingBox();
  return { x: x + 8, y: y + 8 };
}

// Where the links to /target of links.html are, that a trigger has to find.
const linkPlaces = {
  'an image inside a link': (page) => pointOn(page.locator('#linked-image')),
  'an SVG link': (page) => pointOn(page.locator('#svg-link')),
  'a link in open shadow DOM': (page) => pointOn(page.locator('#open-shadow-link')),
  'a link in closed shadow DOM': (page) => pointOn(page.locator('#closed-shadow')),
  'a link around the slot of a closed web component': (page) => pointOn(page.locator('#closed-card b')),
  'a link in an iframe': (page) => pointOn(page.frameLocator('#same-origin').locator('#link')),
  'a link in a cross-origin iframe': (page) => pointOn(page.frameLocator('#cross-origin').locator('#link')),
  'a link in a srcdoc iframe': (page) => pointOn(page.frameLocator('#srcdoc').locator('#link')),
};

// The work area of the primary display, 1920 x 1080 unless the windows are visible.
function workArea(worker) {
  return worker.evaluate(async () => (await chrome.system.display.getInfo()).find((display) => display.isPrimary).workArea);
}

// The window ids of Poplet's own popups.
function popupIds(worker) {
  return worker.evaluate(async () => Object.keys((await chrome.storage.session.get({ popups: {} })).popups).map(Number));
}

// Waits until the content scripts of a loaded page have read the settings, and the last change of them. Before that
// they leave every key and click to the page or follow the old ones, and only a test is fast enough to make one.
// In a popup of Poplet they are also told where they are, a moment after the popup is on record. So they are in a
// pinned tab, when the option for that is on.
async function ready(page, { inPopup = false, isPinnedTab = false } = {}) {
  const session = await page.context().newCDPSession(page);
  const worlds = new Set();
  session.on('Runtime.executionContextCreated', ({ context }) => { if (context.name === 'Poplet') worlds.add(context.id); });
  session.on('Runtime.executionContextDestroyed', ({ executionContextId }) => worlds.delete(executionContextId));
  session.on('Runtime.executionContextsCleared', () => worlds.clear());
  await session.send('Runtime.enable');
  const isCurrent = 'chrome.storage.sync.get().then((stored) => JSON.stringify(Poplet.pageState.settings) === JSON.stringify(Poplet.settings.readSettings(stored)))';
  await expect.poll(async () => {
    const answers = await Promise.all([...worlds].map((contextId) => session
      .send('Runtime.evaluate', { contextId, awaitPromise: true, expression: [inPopup && 'Poplet.pageState.inPopup', isPinnedTab && 'Poplet.pageState.isPinnedTab', isCurrent].filter(Boolean).join(' && ') })
      .catch(() => undefined))); // the PDF viewer replaces the document, and its world with it
    return answers.every((answer) => answer?.result.value);
  }).toBe(true);
  await session.detach();
}

module.exports = { headed, test, expect, windows, popups, workArea, focusWindow, clickMenu, ready, openLinkPopup, closeWithEsc, newPopupId, popupIds, addFrame, pointOn, linkPlaces, useEngines, searches, icon };
