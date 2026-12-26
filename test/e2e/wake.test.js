const { test, expect, popups } = require('./fixtures.js');

// The start of a trigger or hotkey wakes the service worker, so that it runs by the time that one fires.

test.beforeEach(async ({ page, site }) => {
  await page.goto(`${site}/links.html`);
});

// Counts the wakes from now on, in a worker that keeps running. The answer comes when the last one had the time to arrive.
async function countWakes(page, worker) {
  await worker.evaluate(() => {
    globalThis.wakes = 0;
    chrome.runtime.onMessage.addListener(({ type }) => { if (type === 'wake') wakes++; });
  });
  return async () => {
    await page.waitForTimeout(300);
    return worker.evaluate(() => wakes);
  };
}

async function addField(page, html) {
  await page.evaluate((field) => document.body.insertAdjacentHTML('afterbegin', field), html);
  await page.locator('#field').focus();
}

for (const [name, key] of [['modifier', 'Shift'], ['first key of a hotkey', 'Alt']]) {
  test(`OPEN-1, KEY-1: the ${name} starts a stopped service worker and does nothing else`, async ({ page, worker, stopWorker }) => {
    await stopWorker();
    await page.keyboard.down(key);
    // On a stopped worker this would wait forever.
    expect(await popups(worker)).toEqual([]);
    await page.keyboard.up(key);
  });
}

for (const [name, html] of [['an input', '<input id="field">'], ['editable text', '<p id="field" contenteditable>Text</p>']]) {
  test(`OPEN-1: typing capital letters in ${name} wakes nothing, pressing on a link from there does`, async ({ page, worker }) => {
    const wakes = await countWakes(page, worker);
    await addField(page, html);
    for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+A');
    await page.keyboard.press('Shift+ArrowLeft');
    expect(await wakes()).toBe(0);
    await page.keyboard.down('Shift');
    await page.locator('#mailto').hover();
    await page.mouse.down();
    expect(await wakes()).toBe(0);
    await page.mouse.up();
    await page.locator('#field').focus();
    await page.locator('#link').hover();
    await page.mouse.down();
    expect(await wakes()).toBe(1);
  });
}

test('OPEN-1: a modifier held down, one with another key and other keys wake once at most', async ({ page, worker }) => {
  const wakes = await countWakes(page, worker);
  await page.keyboard.press('a');
  await page.keyboard.press('Control+c');
  await page.locator('#link').hover();
  await page.mouse.down();
  await page.mouse.move(0, 0);
  await page.mouse.up();
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', altKey: true })));
  expect(await wakes()).toBe(0);
  for (let i = 0; i < 5; i++) await page.keyboard.down('Shift');
  await page.keyboard.press('ArrowRight');
  expect(await wakes()).toBe(1);
});

for (const [name, stored, shift, alt] of [
  ['modifier+click and double-tap are off', { modifierClick: false }, 0, 1],
  ['only double-tap is on', { modifierClick: false, doubleTap: true }, 1, 1],
  ['the site is blocked', { blockedSites: ['localhost'] }, 0, 1],
  ['no hotkey has it', { hotkeyToggle: '', hotkeySearch: 'Ctrl+Shift+S', hotkeyPin: 'F8', hotkeyReopen: '' }, 1, 0],
]) {
  test(`OPEN-1, KEY-1, SITE-1: when ${name}, the modifier wakes ${shift ? 'the worker' : 'nothing'} and Alt ${alt ? 'the worker' : 'nothing'}`, async ({ page, worker }) => {
    await worker.evaluate((settings) => chrome.storage.sync.set(settings), stored);
    await page.reload();
    const wakes = await countWakes(page, worker);
    await page.keyboard.press('Shift');
    expect(await wakes()).toBe(shift);
    await page.keyboard.press('Alt');
    expect(await wakes()).toBe(shift + alt);
  });
}
