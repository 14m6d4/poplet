const { test, expect, windows, popups, ready, pointOn, linkPlaces, useEngines, searches } = require('./fixtures.js');

test.beforeEach(async ({ page, site, worker }, { title }) => {
  await useEngines(worker, site);
  if (!title.includes('off by default')) await worker.evaluate(() => chrome.storage.sync.set({ doubleTap: true }));
  await page.goto(`${site}/links.html`);
});

async function hover(page, { x, y }) {
  await page.mouse.move(x, y);
}

async function doubleTap(page, key = 'Shift') {
  await page.keyboard.press(key);
  await page.keyboard.press(key);
}

async function expectNoPopup(page, worker) {
  await page.waitForTimeout(500);
  expect(await popups(worker)).toEqual([]);
}

test('OPEN-1, POS-1: tapping the modifier twice opens the link under the pointer, next to it', async ({ page, site, worker }) => {
  await page.evaluate(() => addEventListener('mousemove', (event) => { window.at = event.screenX; }));
  await hover(page, await pointOn(page.locator('#link')));
  await page.keyboard.press('Shift');
  await page.waitForTimeout(100);
  expect(await popups(worker)).toEqual([]);
  await page.keyboard.press('Shift');
  await expect.poll(() => popups(worker)).toMatchObject([{ url: `${site}/target`, left: await page.evaluate(() => at) + 10 }]);
  await page.waitForTimeout(300);
  expect(await windows(worker)).toHaveLength(2);
  expect(page.url()).toBe(`${site}/links.html`);
});

test('OPEN-1, OPEN-2: a double-tap opens the bare image under the pointer', async ({ page, site, worker }) => {
  await hover(page, await pointOn(page.locator('#image')));
  await doubleTap(page);
  await expect.poll(() => popups(worker)).toMatchObject([{ url: `${site}/image.svg` }]);
});

for (const [name, place] of Object.entries(linkPlaces)) {
  test(`OPEN-1: a double-tap works on ${name}`, async ({ page, worker }) => {
    await hover(page, await place(page));
    await doubleTap(page);
    await expect.poll(() => popups(worker)).toMatchObject([{ url: expect.stringMatching(/\/target$/) }]);
    await page.waitForTimeout(300);
    expect(await windows(worker)).toHaveLength(2);
  });
}

test('OPEN-1: a double-tap works on a link around the slot of a web component', async ({ page, site, worker }) => {
  await page.evaluate(() => {
    document.querySelector('p').insertAdjacentHTML('afterend', '<p><span id="card"><b>Card</b></span></p>');
    document.getElementById('card').attachShadow({ mode: 'open' }).innerHTML = '<a href="/target"><slot></slot></a>';
  });
  await hover(page, await pointOn(page.locator('#card b')));
  await doubleTap(page);
  await expect.poll(() => popups(worker)).toMatchObject([{ url: `${site}/target` }]);
});

test('OPEN-1: a double-tap works while an iframe has the focus and the pointer is on the page around it', async ({ page, worker }) => {
  await page.frameLocator('#cross-origin').locator('#link').focus();
  await hover(page, await pointOn(page.locator('#link')));
  await doubleTap(page);
  await expect.poll(() => popups(worker)).toHaveLength(1);
});

test('OPEN-1: after a scroll a double-tap opens what is under the pointer now', async ({ page, site, worker }) => {
  await page.evaluate(() => { document.body.style.height = '5000px'; });
  const { x, y } = await pointOn(page.locator('#link'));
  await hover(page, { x, y: y + 200 });
  await page.evaluate(([left, top]) => {
    const link = Object.assign(document.createElement('a'), { href: '/scrolled', textContent: 'Scrolled' });
    link.style.cssText = `position: absolute; left: ${left - 10}px; top: ${top + 500 - 10}px; padding: 10px`;
    document.body.append(link);
    scrollTo(0, 500);
  }, [x, y + 200]);
  await page.waitForTimeout(200);
  await doubleTap(page);
  await expect.poll(() => popups(worker)).toMatchObject([{ url: `${site}/scrolled` }]);
});

for (const [place, select, target, text] of [
  ['in a paragraph', (page) => page.locator('#text').selectText(), (page) => page.locator('#text'), 'C# & C++ 100% $&'],
  ['in a field', (page) => page.locator('#input').selectText(), (page) => page.locator('#input'), 'words in an input'],
  ['in a closed shadow root', (page) => page.click('#closed-shadow', { clickCount: 3 }), (page) => page.locator('#closed-shadow'), 'text in an closed shadow root'],
  ['in an iframe', (page) => page.frameLocator('#frame').locator('#words').click({ clickCount: 3 }), (page) => page.frameLocator('#frame').locator('#words'), 'words in a frame'],
]) {
  test(`OPEN-1, OPEN-2: a double-tap over text selected ${place} searches it with the first engine`, async ({ page, site, worker }) => {
    await page.goto(`${site}/text.html`);
    await select(page);
    await hover(page, await pointOn(target(page)));
    await doubleTap(page);
    await expect.poll(() => searches(worker)).toEqual([['/first', text]]);
  });
}

test('OPEN-1: a double-tap next to the selected text, or over a password, opens nothing', async ({ page, site, worker }) => {
  await page.goto(`${site}/text.html`);
  await page.locator('#text').selectText();
  await hover(page, await pointOn(page.locator('#button')));
  await doubleTap(page);
  await page.locator('#password').selectText();
  await hover(page, await pointOn(page.locator('#password')));
  await doubleTap(page);
  await expectNoPopup(page, worker);
});

test('OPEN-1: a double-tap on a link in an iframe opens only the link when the page around it is selected', async ({ page, worker }) => {
  await page.evaluate(() => getSelection().selectAllChildren(document.body));
  await hover(page, await linkPlaces['a link in an iframe'](page));
  await doubleTap(page);
  await page.waitForTimeout(500);
  expect(await popups(worker)).toMatchObject([{ url: expect.stringMatching(/\/target$/) }]);
});

for (const [name, between] of Object.entries({
  'another key': ({ keyboard }) => keyboard.press('a'),
  'another modifier': ({ keyboard }) => keyboard.press('Control'),
  'a hotkey': ({ keyboard }) => keyboard.press('Shift+F8'),
  'a click': ({ mouse }) => mouse.click(5, 5),
  'a turn of the wheel': ({ mouse }) => mouse.wheel(0, 1),
})) {
  test(`OPEN-1: ${name} between the taps cancels the double-tap`, async ({ page, worker }) => {
    await worker.evaluate(() => chrome.storage.sync.set({ hotkeyPin: 'Shift+F8' }));
    await ready(page);
    const at = await pointOn(page.locator('#link'));
    await hover(page, at);
    await page.keyboard.press('Shift');
    await between(page);
    if (name === 'a click') await hover(page, at);
    await page.keyboard.press('Shift');
    await expectNoPopup(page, worker);
  });
}

test('OPEN-1: neither a held modifier, nor one used for a capital letter, nor two slow taps are a double-tap', async ({ page, worker }) => {
  const { x, y } = await pointOn(page.locator('#link'));
  await hover(page, { x, y });
  await page.keyboard.down('Shift');
  await page.waitForTimeout(700);
  await page.keyboard.down('Shift'); // repeats while it is held
  await page.keyboard.up('Shift');
  await page.keyboard.press('Shift');
  await page.waitForTimeout(700);
  await page.keyboard.press('Shift+A');
  await page.keyboard.press('Shift+B');
  await page.waitForTimeout(700);
  await page.keyboard.press('Shift');
  await page.waitForTimeout(700);
  await page.keyboard.press('Shift');
  await expectNoPopup(page, worker);
  await page.keyboard.press('Shift');
  await page.keyboard.press('Shift');
  await expect.poll(() => popups(worker)).toHaveLength(1);
});

for (const [name, key, other] of [['ctrl', 'Control', 'Shift'], ['alt', 'Alt', 'Control']]) {
  test(`OPEN-1: a double-tap uses the configured modifier, ${name}`, async ({ page, worker }) => {
    await worker.evaluate((modifier) => chrome.storage.sync.set({ modifier }), name);
    await ready(page);
    await hover(page, await pointOn(page.locator('#link')));
    await doubleTap(page, other);
    await expectNoPopup(page, worker);
    await doubleTap(page, key);
    await expect.poll(() => popups(worker)).toHaveLength(1);
  });
}

// The page sees every key, and nobody kept the browser from acting on one.
async function keysSeen(page, key) {
  await page.evaluate(() => {
    window.keys = [];
    for (const type of ['keydown', 'keyup']) addEventListener(type, (event) => keys.push(`${type} ${event.key} ${event.defaultPrevented}`));
  });
  await hover(page, await pointOn(page.locator('#link')));
  await doubleTap(page, key);
  return page.evaluate(() => keys);
}

const untouched = ['keydown Alt false', 'keyup Alt false', 'keydown Alt false', 'keyup Alt false'];

test('OPEN-1: the double-tap is off by default, and then the page is left alone', async ({ page, worker }) => {
  await worker.evaluate(() => chrome.storage.sync.set({ modifier: 'alt' }));
  await ready(page);
  expect(await keysSeen(page, 'Alt')).toEqual(untouched);
  await expectNoPopup(page, worker);
});

test('OPEN-1, SITE-1: a double-tap does nothing on a blocked site', async ({ page, worker }) => {
  await worker.evaluate(() => chrome.storage.sync.set({ modifier: 'alt', blockedSites: ['localhost'] }));
  await ready(page);
  expect(await keysSeen(page, 'Alt')).toEqual(untouched);
  await expectNoPopup(page, worker);
});

test('OPEN-1: tapping Alt does not open the menu of the browser while the double-tap uses it', async ({ page, worker }) => {
  await worker.evaluate(() => chrome.storage.sync.set({ modifier: 'alt' }));
  await ready(page);
  expect(await keysSeen(page, 'Alt')).toEqual(['keydown Alt false', 'keyup Alt true', 'keydown Alt false', 'keyup Alt true']);
  await expect.poll(() => popups(worker)).toHaveLength(1);
});

test('OPEN-1, SET-1: the options page turns the double-tap on, and open tabs follow — off by default', async ({ page, options, worker }) => {
  const box = options.getByLabel('Double-tap the modifier');
  await expect(box).not.toBeChecked();
  await box.check();
  await expect.poll(() => worker.evaluate(async () => (await chrome.storage.sync.get()).doubleTap)).toBe(true);
  await page.bringToFront();
  await hover(page, await pointOn(page.locator('#link')));
  await doubleTap(page);
  await expect.poll(() => popups(worker)).toHaveLength(1);
});
