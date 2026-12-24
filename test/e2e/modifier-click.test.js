const { test, expect, windows, popups } = require('./fixtures.js');

test.beforeEach(async ({ page, site, worker }) => {
  await page.goto(`${site}/links.html`);
});

const shift = { modifiers: ['Shift'] };

test('OPEN-1: Shift+click on a link opens a popup and nothing else', async ({ page, site, worker }) => {
  await page.click('#link', shift);
  await expect.poll(() => popups(worker)).toMatchObject([{ url: `${site}/target`, incognito: false }]);
  expect(await windows(worker)).toHaveLength(2);
  expect(page.url()).toBe(`${site}/links.html`);
  expect(await page.evaluate(() => clicks)).toEqual([]);
});

test('OPEN-2: every click opens a new popup', async ({ page, worker }) => {
  await page.click('#link', shift);
  await expect.poll(() => popups(worker)).toHaveLength(1);
  await page.click('#link', shift);
  await expect.poll(() => popups(worker)).toHaveLength(2);
});

test('OPEN-2: a bare image opens its own URL', async ({ page, site, worker }) => {
  await page.click('#image', shift);
  await expect.poll(() => popups(worker)).toMatchObject([{ url: `${site}/image.svg` }]);
});

for (const [name, find] of Object.entries({
  'an image inside a link': (page) => page.locator('#linked-image'),
  'an SVG link': (page) => page.locator('#svg-link'),
  'a link in open shadow DOM': (page) => page.locator('#open-shadow-link'),
  'a link in an iframe': (page) => page.frameLocator('#same-origin').locator('#link'),
  'a link in a cross-origin iframe': (page) => page.frameLocator('#cross-origin').locator('#link'),
  'a link in a srcdoc iframe': (page) => page.frameLocator('#srcdoc').locator('#link'),
})) {
  test(`OPEN-1: Shift+click works on ${name}`, async ({ page, worker }) => {
    await find(page).waitFor();
    // Chromium drops input to a cross-origin iframe that moved within the last half second.
    if (name.includes('cross-origin')) await page.waitForTimeout(600);
    await find(page).click(shift);
    await expect.poll(() => popups(worker)).toMatchObject([{ url: expect.stringMatching(/\/target$/) }]);
    expect(await windows(worker)).toHaveLength(2);
  });
}

test('OPEN-1: Shift+click works on a link in closed shadow DOM', async ({ page, site, worker }) => {
  await page.click('#closed-shadow', { ...shift, position: { x: 10, y: 8 } });
  await expect.poll(() => popups(worker)).toMatchObject([{ url: `${site}/target` }]);
});

test('OPEN-2: links that are not http or https are left to the browser', async ({ page, worker }) => {
  await page.click('#script', shift);
  await page.click('#mailto', shift);
  await expect.poll(() => page.evaluate(() => clicks)).toEqual(['script', 'mailto']);
  await page.waitForTimeout(300);
  expect(await popups(worker)).toEqual([]);
});

test('OPEN-1: a click a page makes up does not open a popup', async ({ page, worker }) => {
  await page.evaluate(() => document.getElementById('link').dispatchEvent(
    new MouseEvent('click', { shiftKey: true, bubbles: true, composed: true, cancelable: true })));
  await page.waitForTimeout(300);
  expect(await popups(worker)).toEqual([]);
});

test('OPEN-1: another modifier, or an extra one, is left to the browser', async ({ page, worker }) => {
  await page.evaluate(() => addEventListener('click', (event) => event.preventDefault()));
  await page.click('#link', { modifiers: ['Alt'] });
  await page.click('#link', { modifiers: ['Control', 'Shift'] });
  expect(await page.evaluate(() => clicks)).toEqual(['link', 'link']);
  await page.waitForTimeout(300);
  expect(await popups(worker)).toEqual([]);
});

test('OPEN-1, SET-1: the options page turns the trigger off for a page that is already open', async ({ page, options, worker, site }) => {
  await options.getByLabel('Modifier+click').uncheck();
  await page.bringToFront();
  await page.click('#link', shift);
  await expect.poll(() => page.evaluate(() => clicks)).toEqual(['link']);
  // The browser's own Shift+click: a normal window.
  await expect.poll(() => windows(worker)).toHaveLength(2);
  expect(await popups(worker)).toEqual([]);
});

test('SET-1: the options page changes the modifier for a page that is already open', async ({ page, options, worker, site }) => {
  await options.getByRole('combobox', { name: 'Modifier' }).selectOption('Alt');
  await page.bringToFront();
  await page.click('#link', { modifiers: ['Alt'] });
  await expect.poll(() => popups(worker)).toMatchObject([{ url: `${site}/target` }]);
  await options.reload();
  await expect(options.getByRole('combobox', { name: 'Modifier' })).toHaveValue('alt');
});

test('OPEN-2: a popup opened from an incognito window is incognito', async ({ context, page, options, worker, site }) => {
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
  await expect.poll(() => popups(options)).toMatchObject([{ url: `${site}/target`, incognito: true }]);
});

test('the record of open popups survives a stop of the service worker', async ({ page, worker, stopWorker }) => {
  const recorded = () => worker.evaluate(async () => (await chrome.storage.session.get('popups')).popups);
  const source = (await windows(worker))[0].id;
  await page.click('#link', shift);
  await expect.poll(async () => Object.values(await recorded() ?? {})).toMatchObject([{ kind: 'link', sourceWindowId: source }]);
  await stopWorker();
  await page.click('#link', shift);
  await expect.poll(async () => Object.values(await recorded())).toHaveLength(2);
  const open = await popups(worker);
  expect(Object.keys(await recorded()).map(Number).sort()).toEqual(open.map((popup) => popup.id).sort());

  await worker.evaluate((id) => chrome.windows.remove(id), open[0].id);
  await expect.poll(async () => Object.keys(await recorded())).toEqual([String(open[1].id)]);
});
