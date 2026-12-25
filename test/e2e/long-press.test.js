const { test, expect, windows, popups, ready, pointOn, linkPlaces } = require('./fixtures.js');

test.beforeEach(async ({ page, site, worker }, { title }) => {
  if (!title.includes('off by default')) await worker.evaluate(() => chrome.storage.sync.set({ longPress: true }));
  await page.goto(`${site}/links.html`);
});

const clicks = (page) => page.evaluate(() => window.clicks);

async function press(page, { x, y }) {
  await page.mouse.move(x, y);
  await page.mouse.down();
}

test('OPEN-1: holding the button on a link opens a popup, and the click that follows does nothing', async ({ page, site, worker }) => {
  await press(page, await pointOn(page.locator('#link')));
  await expect.poll(() => popups(worker)).toMatchObject([{ url: `${site}/target` }]);
  await page.mouse.up();
  await page.waitForTimeout(500);
  expect(await clicks(page)).toEqual([]);
  expect(page.url()).toBe(`${site}/links.html`);
  expect(await windows(worker)).toHaveLength(2);
});

test('OPEN-1: the next click after a long press is a normal one, with the mouse and with the keyboard', async ({ page, worker }) => {
  const at = await pointOn(page.locator('#script'));
  await press(page, await pointOn(page.locator('#link')));
  await expect.poll(() => popups(worker)).toHaveLength(1);
  // As when the button is released over another window.
  await page.evaluate(() => addEventListener('click', (event) => { if (event.target.id !== 'script') event.preventDefault(); }));
  await page.focus('#link');
  await page.keyboard.press('Enter');
  expect(await clicks(page)).toEqual(['link']);
  await page.mouse.up();
  await page.mouse.click(at.x, at.y);
  expect(await clicks(page)).toEqual(['link', 'script']);
  expect(await popups(worker)).toHaveLength(1);
});

test('OPEN-1, OPEN-2: a long press on a bare image opens the image', async ({ page, site, worker }) => {
  await press(page, await pointOn(page.locator('#image')));
  await expect.poll(() => popups(worker)).toMatchObject([{ url: `${site}/image.svg` }]);
});

// The other places take the same path as here or as Shift+click.
for (const name of ['an SVG link', 'a link in closed shadow DOM', 'a link in a cross-origin iframe']) {
  test(`OPEN-1: a long press works on ${name}`, async ({ page, worker }) => {
    await press(page, await linkPlaces[name](page));
    await expect.poll(() => popups(worker)).toMatchObject([{ url: expect.stringMatching(/\/target$/) }]);
    await page.mouse.up();
    await page.waitForTimeout(300);
    expect(await windows(worker)).toHaveLength(2);
    expect(page.frames().map((frame) => frame.url()).filter((url) => url.endsWith('/target'))).toEqual([]);
  });
}

for (const [name, end] of Object.entries({
  'moving the pointer, as to select text,': ({ mouse }, { x, y }) => mouse.move(x + 6, y),
  'the wheel': ({ mouse }) => mouse.wheel(0, 20),
  'a scroll': (page) => page.evaluate(() => { document.body.style.height = '5000px'; scrollBy(0, 5); }),
  'a key': ({ keyboard }) => keyboard.press('Escape'),
  'another button': ({ mouse }) => mouse.down({ button: 'right' }),
  'a release': ({ mouse }) => mouse.up(),
})) {
  test(`OPEN-1: ${name} before the time is up ends a long press`, async ({ page, worker }) => {
    // Long enough to be ended in time on a slow machine.
    await worker.evaluate(() => chrome.storage.sync.set({ longPressMs: 1500 }));
    await page.evaluate(() => {
      addEventListener('click', (event) => event.preventDefault());
      // Otherwise a move starts a drag, which ends the press as well.
      document.getElementById('link').draggable = false;
    });
    await ready(page);
    const at = await pointOn(page.locator('#link'));
    await press(page, at);
    await end(page, at);
    await page.waitForTimeout(2000);
    expect(await popups(worker)).toEqual([]);
  });
}

test('OPEN-1: something else on the page that scrolls by itself does not end a long press', async ({ page, worker }) => {
  const at = await pointOn(page.locator('#link'));
  await page.evaluate(() => {
    const log = Object.assign(document.createElement('div'), { style: 'height: 50px; overflow: auto', innerHTML: '<p style="height: 9000px">' });
    document.body.append(log);
    window.scrolls = 0;
    log.addEventListener('scroll', () => { scrolls++; });
    setInterval(() => { log.scrollTop += 5; }, 100);
  });
  await press(page, at);
  await expect.poll(() => popups(worker)).toHaveLength(1);
  expect(await page.evaluate(() => scrolls)).toBeGreaterThan(0);
});

test('OPEN-1: a hand that is not quite still can make a long press', async ({ page, worker }) => {
  const { x, y } = await pointOn(page.locator('#link'));
  await press(page, { x, y });
  await page.mouse.move(x + 2, y + 1);
  await expect.poll(() => popups(worker)).toHaveLength(1);
});

test('OPEN-1: moving on after a long press starts no drag', async ({ page, worker }) => {
  await worker.evaluate(() => chrome.storage.sync.set({ drag: true }));
  await ready(page);
  const { x, y } = await pointOn(page.locator('#link'));
  await page.evaluate(() => { window.drags = 0; addEventListener('dragstart', () => { drags++; }); });
  await press(page, { x, y });
  await expect.poll(() => popups(worker)).toHaveLength(1);
  await page.mouse.move(x + 100, y, { steps: 3 });
  await page.mouse.up();
  expect(await page.evaluate(() => drags)).toBe(0);
  expect(await popups(worker)).toHaveLength(1);
});

test('OPEN-1, OPEN-2: a long press with a modifier, or on a link that is not HTTP(S), is left to the browser', async ({ page, worker }) => {
  await press(page, await pointOn(page.locator('#script')));
  await page.waitForTimeout(1000);
  await page.mouse.up();
  await expect.poll(() => clicks(page)).toEqual(['script']);
  await page.evaluate(() => addEventListener('click', (event) => event.preventDefault()));
  await page.keyboard.down('Control');
  await press(page, await pointOn(page.locator('#link')));
  await page.waitForTimeout(1000);
  await page.mouse.up();
  await page.keyboard.up('Control');
  await expect.poll(() => clicks(page)).toEqual(['script', 'link']);
  expect(await popups(worker)).toEqual([]);
});

test('OPEN-1: a long press is off by default, and then the click goes to the page', async ({ page, site, worker }) => {
  await press(page, await pointOn(page.locator('#link')));
  await page.waitForTimeout(1000);
  await page.mouse.up();
  await page.waitForURL(`${site}/target`);
  expect(await popups(worker)).toEqual([]);
});

test('OPEN-1, SITE-1: a long press on a blocked site goes to the page', async ({ page, site, worker }) => {
  await worker.evaluate(() => chrome.storage.sync.set({ blockedSites: ['localhost'] }));
  await press(page, await pointOn(page.locator('#link')));
  await page.waitForTimeout(1000);
  await page.mouse.up();
  await page.waitForURL(`${site}/target`);
  expect(await popups(worker)).toEqual([]);
});

test('OPEN-1, SET-1: the options page turns the long press on and changes its time, and open tabs follow — off by default', async ({ page, options, worker }) => {
  const time = options.getByLabel('Long press time (ms)');
  await expect(time).toHaveValue('600');
  await time.fill('2000');
  await time.blur();
  await options.getByLabel('Long press on a link').check();
  await expect.poll(() => worker.evaluate(() => chrome.storage.sync.get())).toEqual({ longPress: true, longPressMs: 2000 });
  await page.bringToFront();
  await press(page, await pointOn(page.locator('#link')));
  await page.waitForTimeout(1000);
  expect(await popups(worker)).toEqual([]);
  await expect.poll(() => popups(worker)).toHaveLength(1);
});
