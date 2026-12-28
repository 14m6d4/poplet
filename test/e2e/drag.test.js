const { test, expect, windows, popups, ready, pointOn, linkPlaces, useEngines, searches } = require('./fixtures.js');

test.beforeEach(async ({ page, site, worker }) => {
  await useEngines(worker, site);
  await page.goto(`${site}/links.html`);
});

const link = (page) => pointOn(page.locator('#link'));

// Drags with real input. Playwright tells the page where a drag is in the coordinates of the page instead of those of
// the screen, which adds the frame of the window to the distance.
async function dragBy(page, { x, y }, dx, dy = 0) {
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 2 });
  await page.mouse.move(x + dx, y + dy, { steps: 2 });
}

async function dragAndDrop(page, from, dx, dy) {
  await dragBy(page, from, dx, dy);
  await page.mouse.up();
}

// A drag that began in another window or program. Returns whether each dragover was accepted.
async function dragWordsOver(context, page, x, y) {
  await page.evaluate(() => {
    window.accepted = [];
    addEventListener('dragover', (event) => { setTimeout(() => accepted.push(event.defaultPrevented)); });
  });
  const session = await context.newCDPSession(page);
  const data = { items: [{ mimeType: 'text/plain', data: 'words' }], dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver', 'dragOver', 'drop']) await session.send('Input.dispatchDragEvent', { type, x, y, data });
  await expect.poll(() => page.evaluate(() => accepted.length)).toBeGreaterThan(0);
  return [...new Set(await page.evaluate(() => accepted))];
}

async function expectNoPopup(page, worker) {
  await page.waitForTimeout(500);
  expect(await popups(worker)).toEqual([]);
}

test('OPEN-1: a link that is dropped on nothing opens in a popup', async ({ page, site, worker }) => {
  await page.evaluate(() => { window.drops = 0; document.addEventListener('drop', () => { drops++; }); });
  await dragAndDrop(page, await link(page), 200);
  await expect.poll(() => popups(worker)).toMatchObject([{ url: `${site}/target` }]);
  await page.waitForTimeout(300);
  expect(await windows(worker)).toHaveLength(2);
  expect(page.url()).toBe(`${site}/links.html`);
  // A page that did not accept the drop is not told of one.
  expect(await page.evaluate(() => [clicks, drops])).toEqual([[], 0]);
});

test('OPEN-1, OPEN-2: a bare image that is dropped on nothing opens', async ({ page, site, worker }) => {
  await dragAndDrop(page, await pointOn(page.locator('#image')), 200);
  await expect.poll(() => popups(worker)).toMatchObject([{ url: `${site}/image.svg` }]);
});

for (const [name, place] of Object.entries(linkPlaces)) {
  if (name.includes('slot')) continue; // the browser does not drag such a link
  if (['a link in open shadow DOM', 'a link in an iframe'].includes(name)) continue; // the closed root and the cross-origin iframe need more
  test(`OPEN-1: dragging works on ${name}`, async ({ page, worker }) => {
    await dragAndDrop(page, await place(page), 150);
    await expect.poll(() => popups(worker)).toMatchObject([{ url: expect.stringMatching(/\/target$/) }]);
    expect(await windows(worker)).toHaveLength(2);
  });
}

test('OPEN-1: a link that is dragged out of an iframe opens', async ({ page, site, worker }) => {
  const { x, y } = await linkPlaces['a link in an iframe'](page);
  await dragBy(page, { x, y }, 0, -150);
  await page.waitForTimeout(500); // the page around the iframe has to hear of the drag
  await page.mouse.move(x, y - 160);
  await page.mouse.up();
  await expect.poll(() => popups(worker)).toMatchObject([{ url: `${site}/target` }]);
});

test('OPEN-1, OPEN-2: dragging selected text searches it with the first engine', async ({ page, site, worker }) => {
  await page.goto(`${site}/text.html`);
  await page.locator('#text').selectText();
  await dragAndDrop(page, await pointOn(page.locator('#text')), 300);
  await expect.poll(() => searches(worker)).toEqual([['/first', 'C# & C++ 100% $&']]);
});

test('OPEN-1, OPEN-2: dragging text selected in a field, or a selection by the link in it, searches the text', async ({ page, site, worker }) => {
  await page.goto(`${site}/text.html`);
  await page.locator('#area').selectText();
  await dragAndDrop(page, await pointOn(page.locator('#area')), 400, -30);
  await expect.poll(() => searches(worker)).toEqual([['/first', 'first line\nsecond line']]);
  await page.evaluate(() => {
    document.getElementById('text').innerHTML = 'words and <a href="/target">a link</a>';
    getSelection().selectAllChildren(document.getElementById('text'));
  });
  await dragAndDrop(page, await pointOn(page.locator('#text a')), 300);
  await expect.poll(async () => (await searches(worker)).map(([, text]) => text).sort()).toEqual(['first line\nsecond line', 'words and a link']);
});

test('OPEN-1: a drag of less than 50 px opens nothing, and one of 50 px does', async ({ page, worker }) => {
  const from = await link(page);
  await page.evaluate(() => addEventListener('mousemove', (event) => { window.frameSize = [event.screenX - event.clientX, event.screenY - event.clientY]; }));
  await page.mouse.move(from.x, from.y);
  const [left, top] = await page.evaluate(() => frameSize);
  await dragAndDrop(page, from, left + 29, top + 39);
  await expectNoPopup(page, worker);
  await dragAndDrop(page, from, left + 30, top + 40);
  await expect.poll(() => popups(worker)).toHaveLength(1);
});

// A quick drag ends right after it came onto another element, where the browser has only sent dragenter. mouse.up()
// cannot show that, because Playwright has sent a dragover to the same place before it.
test('OPEN-1: a quick drag opens a popup', async ({ context, page, site, worker }) => {
  const { x, y } = await link(page);
  await dragBy(page, { x, y }, 10);
  const session = await context.newCDPSession(page);
  await session.send('Input.dispatchDragEvent', { type: 'drop', x: x + 200, y, data: { items: [], dragOperationsMask: 1 } });
  await expect.poll(() => popups(worker)).toMatchObject([{ url: `${site}/target` }]);
});

test('OPEN-1: Esc during a drag opens nothing', async ({ page, worker }) => {
  await dragBy(page, await link(page), 200);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expectNoPopup(page, worker);
});

for (const stops of [false, true]) {
  test(`OPEN-1: a drop on a target that accepts it${stops ? ' and stops the event' : ''} opens nothing`, async ({ page, worker }) => {
    await page.evaluate((stop) => {
      window.dropped = [];
      const target = document.getElementById('image');
      target.addEventListener('dragover', (event) => { event.preventDefault(); if (stop) event.stopPropagation(); });
      target.addEventListener('drop', (event) => { event.preventDefault(); dropped.push(event.dataTransfer.getData('text/uri-list')); });
    }, stops);
    const from = await link(page);
    const to = await pointOn(page.locator('#image'));
    await dragAndDrop(page, from, to.x - from.x, to.y - from.y);
    await expectNoPopup(page, worker);
    expect(await page.evaluate(() => dropped)).toEqual([expect.stringMatching(/\/target$/)]);
  });
}

test('OPEN-1: a drop opens a popup when the page prevents the dragover event to refuse the drop', async ({ page, site, worker }) => {
  await page.evaluate(() => addEventListener('dragover', (event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'none'; }));
  await dragAndDrop(page, await link(page), 200);
  await expect.poll(() => popups(worker)).toMatchObject([{ url: `${site}/target` }]);
});

for (const capture of [false, true]) {
  test(`OPEN-1: a drop opens a popup when the page only stops the dragover event while it ${capture ? 'goes down' : 'bubbles'}`, async ({ page, site, worker }) => {
    await page.evaluate((options) => document.body.addEventListener('dragover', (event) => event.stopPropagation(), options), { capture });
    await dragAndDrop(page, await link(page), 200);
    await expect.poll(() => popups(worker)).toMatchObject([{ url: `${site}/target` }]);
  });
}

test('OPEN-1: a drop on a text field goes into the field', async ({ page, site, worker }) => {
  await page.evaluate(() => { document.querySelector('p').insertAdjacentHTML('afterend', '<p><textarea></textarea></p>'); });
  const from = await link(page);
  const to = await pointOn(page.locator('textarea'));
  await dragAndDrop(page, from, to.x - from.x, to.y - from.y);
  await expect(page.locator('textarea')).toHaveValue(`${site}/target`);
  await expectNoPopup(page, worker);
});

test('OPEN-1: a drag that the site only lets be moved is left to the site', async ({ page, worker }) => {
  await page.evaluate(() => {
    window.ends = [];
    addEventListener('dragstart', (event) => { event.dataTransfer.effectAllowed = 'move'; });
    addEventListener('dragend', (event) => { ends.push(event.dataTransfer.dropEffect); });
  });
  await dragAndDrop(page, await link(page), 200);
  await expectNoPopup(page, worker);
  expect(await page.evaluate(() => ends)).toEqual(['none']);
});

test('OPEN-1, OPEN-2: dragging a link that is not HTTP(S) opens nothing', async ({ page, worker }) => {
  await dragAndDrop(page, await pointOn(page.locator('#mailto')), 200);
  await expectNoPopup(page, worker);
});

test('OPEN-1: a drag from elsewhere is left alone, also after one that the page cut short', async ({ context, page, worker }) => {
  const { x, y } = await link(page);
  await dragBy(page, { x, y }, 200);
  await page.evaluate(() => document.getElementById('link').remove()); // no dragend reaches the page
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await page.mouse.move(x + 210, y);
  expect(await dragWordsOver(context, page, x + 200, y)).toEqual([false]);
  await expectNoPopup(page, worker);
});

test('OPEN-1: a drag from elsewhere is left alone right after one that opened a popup', async ({ context, page, worker }) => {
  const from = await link(page);
  await dragAndDrop(page, from, 200);
  await expect.poll(() => popups(worker)).toHaveLength(1);
  expect(await dragWordsOver(context, page, from.x + 200, from.y)).toEqual([false]);
});

test('OPEN-1, SITE-1: a drop is left alone when the site is blocked by then', async ({ page, worker }) => {
  const { x, y } = await link(page);
  await dragBy(page, { x, y }, 200);
  await worker.evaluate(() => chrome.storage.sync.set({ blockedSites: ['localhost'] }));
  await page.waitForTimeout(500); // the page has to hear of the change
  await page.mouse.move(x + 210, y);
  await page.mouse.up();
  await expectNoPopup(page, worker);
});

// What the page sees of a drag of its link and of its SVG link.
async function whatThePageSees(page) {
  await page.evaluate(() => {
    window.seen = [];
    for (const type of ['dragstart', 'dragover', 'drop', 'dragend']) {
      addEventListener(type, (event) => setTimeout(() => seen.push(`${type} ${event.defaultPrevented}`)));
    }
  });
  await dragAndDrop(page, await link(page), 200);
  await dragAndDrop(page, await pointOn(page.locator('#svg-link')), 200);
  await page.waitForTimeout(100);
  return [...new Set(await page.evaluate(() => seen))];
}

const untouched = ['dragstart false', 'dragover false', 'dragend false'];

test('OPEN-1: with dragging off the page is left alone', async ({ page, worker }) => {
  await worker.evaluate(() => chrome.storage.sync.set({ drag: false }));
  await ready(page);
  expect(await whatThePageSees(page)).toEqual(untouched);
  await expectNoPopup(page, worker);
});

test('OPEN-1, SITE-1: dragging does nothing on a blocked site', async ({ page, worker }) => {
  await worker.evaluate(() => chrome.storage.sync.set({ blockedSites: ['localhost'] }));
  await ready(page);
  expect(await whatThePageSees(page)).toEqual(untouched);
  await expectNoPopup(page, worker);
});

test('OPEN-1: pressing an SVG link without a drag leaves its style as it was', async ({ page, worker }) => {
  const styles = () => page.evaluate(() => document.querySelector('svg a').getAttribute('style'));
  await page.evaluate(() => addEventListener('click', (event) => event.preventDefault()));
  const { x, y } = await pointOn(page.locator('#svg-link'));
  await page.mouse.click(x, y);
  expect(await styles()).toBe(null);
  await dragAndDrop(page, { x, y }, 200);
  await expect.poll(() => popups(worker)).toHaveLength(1);
  expect(await styles()).toBe(null);
});

test('OPEN-1, SET-1: the options page turns dragging off and on, and open tabs follow', async ({ page, options, worker }) => {
  const box = options.getByLabel('Drag a link');
  await expect(box).toBeChecked();
  for (const on of [false, true]) {
    await box.setChecked(on);
    await expect.poll(() => worker.evaluate(async () => (await chrome.storage.sync.get()).drag)).toBe(on);
    await page.bringToFront();
    await dragAndDrop(page, await link(page), 200);
    if (on) await expect.poll(() => popups(worker)).toHaveLength(1);
    else await expectNoPopup(page, worker);
  }
});

test('OPEN-1, SET-1: the options page sets how long a drag has to be, and open tabs follow', async ({ page, options, worker }) => {
  const distance = options.getByLabel('Shortest drag (px)');
  await expect(distance).toHaveValue('50');
  for (const [px, count] of [[400, 0], [10, 1]]) {
    await distance.fill(String(px));
    await distance.press('Tab');
    await expect.poll(() => worker.evaluate(async () => (await chrome.storage.sync.get()).dragDistance)).toBe(px);
    await page.bringToFront();
    await dragAndDrop(page, await link(page), 200);
    if (count) await expect.poll(() => popups(worker)).toHaveLength(count);
    else await expectNoPopup(page, worker);
  }
});
