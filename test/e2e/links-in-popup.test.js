const { headed, test, expect, windows, popups, focusWindow, ready, openLinkPopup, popupIds, addFrame } = require('./fixtures.js');

let normalId;

test.beforeEach(async ({ page, site, worker }) => {
  await page.goto(`${site}/source`);
  normalId = (await windows(worker))[0].id;
});

// Gives the normal window the focus as soon as a tab is created, as the browser does by itself in visible windows
// (PRD, "Verified on Edge").
function focusNormalWithNextTab(worker) {
  if (headed) return;
  return worker.evaluate((windowId) => {
    chrome.tabs.onCreated.addListener(function listener() {
      chrome.tabs.onCreated.removeListener(listener);
      globalThis.focusedId = windowId;
      const { update } = chrome.windows;
      chrome.windows.update = (id, changes) => {
        if (changes.focused) globalThis.focusedId = id;
        return update(id, changes);
      };
      chrome.windows.onFocusChanged.dispatch(windowId);
    });
  }, normalId);
}

// The window with the focus. Headless Chromium gives it to all of them, so there it is the last one that got it
// since focusNormalWithNextTab.
function focusedWindow(worker) {
  return worker.evaluate(async () => globalThis.focusedId ?? (await chrome.windows.getLastFocused()).id);
}

function tabsOf(worker, windowId) {
  return worker.evaluate(async (id) => (await chrome.tabs.query({ windowId: id })).map(({ url, pendingUrl, active }) => ({ url: pendingUrl || url, active })), windowId);
}

test('OPEN-4: a tab that a popup opens by script becomes a link popup, and the first one stays', async ({ page, site, worker }) => {
  const { popup, id } = await openLinkPopup(page, worker, `${site}/one`);
  await focusNormalWithNextTab(worker);
  await popup.evaluate(() => { window.child = window.open('/two'); });
  await expect.poll(async () => (await popups(worker)).map(({ url }) => url)).toEqual([`${site}/one`, `${site}/two`]);
  await expect.poll(() => popupIds(worker)).toHaveLength(2);
  await page.waitForTimeout(300);
  expect(await popupIds(worker)).toContain(id);
  expect(await popup.evaluate(() => child.location.pathname)).toBe('/two');
  expect(await tabsOf(worker, normalId)).toHaveLength(1);
  // CLOSE-1: the first popup is right behind the new one, or closing that one would focus the normal window.
  if (headed) {
    const child = await focusedWindow(worker);
    expect((await popupIds(worker)).filter((popupId) => popupId !== id)).toEqual([child]);
    await worker.evaluate((childId) => chrome.windows.remove(childId), child);
    await page.waitForTimeout(500);
    expect(await popupIds(worker)).toEqual([id]);
    expect(await focusedWindow(worker)).toBe(id);
  } else {
    // Headless, a new window does not count as the last one that got the focus.
    expect(await focusedWindow(worker)).toBe(id);
  }

  await focusWindow(worker, normalId);
  await expect.poll(() => popups(worker)).toEqual([]);
});

// A tab forgets its opener when that one closes. This makes the next popup close after a new tab is reported, but
// before the extension has looked that tab up.
function answerLookupsAfterClose(worker) {
  return worker.evaluate(() => {
    const closed = new Promise((resolve) => chrome.tabs.onRemoved.addListener(resolve));
    const query = chrome.tabs.query;
    chrome.tabs.query = async (...args) => { await closed; return query(...args); };
  });
}

for (const stopped of [false, true]) {
  test(`OPEN-4: a tab becomes a link popup when its opener closes at once${stopped ? ', with the service worker stopped' : ''}`, async ({ page, site, worker, options, stopWorker }) => {
    await page.bringToFront();
    const { popup, id } = await openLinkPopup(page, worker, `${site}/one`);
    if (stopped) await stopWorker();
    await popup.evaluate(() => { window.open('/two'); setTimeout(() => window.close(), 0); });
    await expect.poll(() => popups(options)).toMatchObject([{ url: `${site}/two` }]);
    await expect.poll(() => popupIds(options)).toHaveLength(1);
    expect(await popupIds(options)).not.toContain(id);
    expect(await tabsOf(options, normalId)).toHaveLength(2);
  });
}

test('OPEN-4: a tab becomes a link popup when its opener is gone before it can be looked up', async ({ page, site, worker }) => {
  const { id } = await openLinkPopup(page, worker, `${site}/one`);
  await answerLookupsAfterClose(worker);
  await worker.evaluate(async ([popupId, windowId, url]) => {
    await chrome.tabs.create({ windowId, url });
    await chrome.windows.remove(popupId);
  }, [id, normalId, `${site}/two`]);
  await expect.poll(() => popups(worker)).toMatchObject([{ url: `${site}/two` }]);
  await expect.poll(() => tabsOf(worker, normalId)).toEqual([{ url: `${site}/source`, active: true }]);
});

test('OPEN-4, CLOSE-1: a tab that closes at once does not make its popup close, with the service worker stopped', async ({ page, site, worker, stopWorker }) => {
  const { popup, id } = await openLinkPopup(page, worker, `${site}/one`);
  await stopWorker();
  await popup.evaluate(() => { const child = window.open('/two'); setTimeout(() => child.close(), 0); });
  if (!headed) {
    // A worker that is just starting can run focusWindow before the browser tells it of the tab, unlike a real focus.
    await expect.poll(() => worker.evaluate(async () => (await chrome.storage.session.get('popupTab')).popupTab?.createdAt)).toBeTruthy();
    await focusWindow(worker, normalId);
  }
  await page.waitForTimeout(300);
  expect(await popups(worker)).toMatchObject([{ id }]);

  await focusWindow(worker, normalId);
  await expect.poll(() => popups(worker)).toEqual([]);
});

test('OPEN-4, CLOSE-1: a tab that closes at once leaves the focus to the popup that had it', async ({ page, site, worker }) => {
  await openLinkPopup(page, worker, `${site}/one`);
  const { popup, id } = await openLinkPopup(page, worker, `${site}/two`);
  await focusWindow(worker, id);
  await focusNormalWithNextTab(worker);
  await popup.evaluate(() => { window.open('/three').close(); });
  await page.waitForTimeout(500);
  expect(await popups(worker)).toHaveLength(2);
  expect(await focusedWindow(worker)).toBe(id);
});

test('OPEN-4: two tabs opened in one go both become link popups, with the service worker stopped', async ({ page, site, worker, options, stopWorker }) => {
  await page.bringToFront();
  const { popup } = await openLinkPopup(page, worker, `${site}/one`);
  await stopWorker();
  await popup.evaluate(() => { window.open('/two'); window.open('/three'); });
  await expect.poll(async () => (await popups(options)).map(({ url }) => url).sort()).toEqual([`${site}/one`, `${site}/three`, `${site}/two`]);
  await expect.poll(() => popupIds(options)).toHaveLength(3);
  expect(await tabsOf(options, normalId)).toMatchObject([{ active: true }, { active: false }]);
});

test('OPEN-4: a tab the user opens while a popup is closing stays a tab', async ({ page, site, worker }) => {
  const { id } = await openLinkPopup(page, worker, `${site}/one`);
  // The new tab is reported right after the popup's tab has gone, before the popup's window has.
  await worker.evaluate(async ([popupId, windowId, url]) => {
    const tab = await chrome.tabs.create({ windowId, url });
    chrome.tabs.onRemoved.addListener(() => chrome.tabs.onCreated.dispatch(tab));
    await chrome.windows.remove(popupId);
  }, [id, normalId, `${site}/two`]);
  await expect.poll(() => popupIds(worker)).not.toContain(id);
  await page.waitForTimeout(300);
  expect(await popups(worker)).toEqual([]);
  expect(await tabsOf(worker, normalId)).toHaveLength(2);
});

test('OPEN-4, CLOSE-1: a tab the user opens while auto-close is closing a popup stays a tab', async ({ page, site, worker }) => {
  const { id } = await openLinkPopup(page, worker, `${site}/one`);
  await answerLookupsAfterClose(worker);
  await worker.evaluate(([windowId, url]) => {
    const remove = chrome.windows.remove;
    chrome.windows.remove = async (popupId) => {
      await chrome.tabs.create({ windowId, url });
      await remove(popupId);
    };
  }, [normalId, `${site}/two`]);
  await focusWindow(worker, normalId);
  await expect.poll(() => popupIds(worker)).not.toContain(id);
  await page.waitForTimeout(300);
  expect(await popups(worker)).toEqual([]);
  expect(await tabsOf(worker, normalId)).toHaveLength(2);
});

test('OPEN-4: a tab the user opens while a popup is open stays a tab', async ({ page, site, worker }) => {
  await worker.evaluate(() => chrome.storage.sync.set({ autoClose: false })); // the tab gives the normal window the focus
  const { id } = await openLinkPopup(page, worker, `${site}/one`);
  await worker.evaluate(([windowId, url]) => chrome.tabs.create({ windowId, url }), [normalId, `${site}/two`]);
  await page.waitForTimeout(300);
  expect(await popupIds(worker)).toEqual([id]);
  expect(await tabsOf(worker, normalId)).toHaveLength(2);
});

test('OPEN-4: the normal window keeps showing the tab it showed', async ({ context, page, site, worker }) => {
  await (await context.newPage()).goto(`${site}/other`);
  await context.newPage();
  await page.bringToFront();
  const { popup } = await openLinkPopup(page, worker, `${site}/one`);
  await popup.evaluate(() => { window.open('/two'); });
  await expect.poll(() => popupIds(worker)).toHaveLength(2);
  expect((await tabsOf(worker, normalId)).map(({ active }) => active)).toEqual([true, false, false]);
});

test('OPEN-4: middle click in a popup opens a tab in the normal window, closes nothing and leaves the popup the focus', async ({ page, site, worker }) => {
  const { popup, id } = await openLinkPopup(page, worker, `${site}/popup.html`);
  await focusWindow(worker, id);
  await focusNormalWithNextTab(worker);
  await popup.click('#plain', { button: 'middle' });
  await expect.poll(() => tabsOf(worker, normalId)).toMatchObject([{}, { url: `${site}/target`, active: false }]);
  await page.waitForTimeout(300);
  expect(await popups(worker)).toMatchObject([{ url: `${site}/popup.html` }]);
  // Otherwise a click in the normal window gives no focus event, and the popup never closes.
  expect(await focusedWindow(worker)).toBe(id);
});

test('ACT-4, OPEN-4: the source page stays dimmed when a middle click in its popup opens a tab', async ({ page, site, worker }) => {
  const cover = page.locator('html > [popover]');
  const { popup } = await openLinkPopup(page, worker, `${site}/popup.html`);
  await expect(cover).toHaveCount(1);
  await focusNormalWithNextTab(worker);
  await popup.click('#plain', { button: 'middle' });
  await expect.poll(() => tabsOf(worker, normalId)).toHaveLength(2);
  await page.waitForTimeout(300);
  await expect(cover).toHaveCount(1);

  await focusWindow(worker, normalId);
  await expect(cover).toHaveCount(0);
});

test('OPEN-1, OPEN-4: Shift+click in a popup opens a normal window when the modifier is another key', async ({ page, site, worker, options }) => {
  const { popup, id } = await openLinkPopup(page, worker, `${site}/popup.html`);
  await options.getByRole('combobox', { name: 'Modifier' }).selectOption('Alt');
  await popup.bringToFront();
  await ready(popup);
  await popup.click('#plain', { modifiers: ['Shift'] });
  await expect.poll(() => windows(worker)).toHaveLength(3);
  await page.waitForTimeout(300);
  expect(await popupIds(worker)).toEqual([id]);
  expect(await windows(worker)).toMatchObject([{ id: normalId }, { id }, { type: 'normal', url: `${site}/target` }]);
});

test('OPEN-4: a tab opened by script becomes a link popup when no normal window is open', async ({ page, site, worker }) => {
  const { popup, id } = await openLinkPopup(page, worker, `${site}/one`);
  await worker.evaluate((windowId) => chrome.windows.remove(windowId), normalId);
  await expect.poll(() => windows(worker)).toHaveLength(1);
  await popup.evaluate(() => { window.open('/two'); });
  await expect.poll(() => popupIds(worker)).toHaveLength(2);
  await expect.poll(() => windows(worker)).toMatchObject([{ id }, { type: 'popup', url: `${site}/two` }]);
});

test('OPEN-4: middle click in a popup opens a normal window when none is open', async ({ page, site, worker }) => {
  const { popup, id } = await openLinkPopup(page, worker, `${site}/popup.html`);
  await worker.evaluate((windowId) => chrome.windows.remove(windowId), normalId);
  await expect.poll(() => windows(worker)).toHaveLength(1);
  await popup.click('#plain', { button: 'middle' });
  await expect.poll(() => windows(worker)).toHaveLength(2);
  await popup.waitForTimeout(500);
  expect(await popupIds(worker)).toEqual([id]);
  expect(await windows(worker)).toMatchObject([{ id }, { type: 'normal', url: `${site}/target` }]);
});

test('OPEN-4: a tab opened from a normal window stays a tab, and does not hold back auto-close', async ({ page, site, worker }) => {
  await openLinkPopup(page, worker, `${site}/one`);
  await focusNormalWithNextTab(worker);
  await page.evaluate(() => { window.open('/two'); });
  await expect.poll(() => popups(worker)).toEqual([]);
  expect(await tabsOf(worker, normalId)).toHaveLength(2);
});

test('OPEN-4, CLOSE-1: only the first focus within a second of the new tab is not the user going back', async ({ page, site, worker }) => {
  const { popup } = await openLinkPopup(page, worker, `${site}/popup.html`);
  await focusNormalWithNextTab(worker);
  await popup.click('#plain', { button: 'middle' });
  await expect.poll(() => tabsOf(worker, normalId)).toHaveLength(2);
  await page.waitForTimeout(300); // no user is back before the browser has moved the focus
  await focusWindow(worker, normalId);
  await expect.poll(() => popups(worker)).toEqual([]);

  const { popup: next } = await openLinkPopup(page, worker, `${site}/popup.html`);
  await next.click('#plain', { button: 'middle' });
  await page.waitForTimeout(1100);
  await focusWindow(worker, normalId);
  await expect.poll(() => popups(worker)).toEqual([]);
});

test('OPEN-4, CLOSE-1, ACT-4: going back closes the popups and ends the dimming while a page opened by script still loads', async ({ page, site, worker }) => {
  const cover = page.locator('html > [popover]');
  const { popup } = await openLinkPopup(page, worker, `${site}/one`);
  await expect(cover).toHaveCount(1);
  await focusNormalWithNextTab(worker);
  await popup.evaluate(() => { window.open('/endless-page'); });
  await expect.poll(() => popupIds(worker)).toHaveLength(2);
  await page.waitForTimeout(300);
  expect(await popups(worker)).toHaveLength(2);
  await expect(cover).toHaveCount(1);

  await focusWindow(worker, normalId);
  await expect.poll(() => popups(worker)).toEqual([]);
  await expect(cover).toHaveCount(0);
});

test('OPEN-4, CLOSE-1, ACT-4: going back closes the popups and ends the dimming while a page opened by script is busy', async ({ page, site, worker }) => {
  const cover = page.locator('html > [popover]');
  const { popup } = await openLinkPopup(page, worker, `${site}/one`);
  await expect(cover).toHaveCount(1);
  await focusNormalWithNextTab(worker);
  // The new page shares the main thread of its opener, which waits here for an answer that never comes.
  await popup.evaluate(() => {
    setTimeout(() => {
      window.open('');
      const request = new XMLHttpRequest();
      request.open('GET', '/endless-page', false);
      request.send();
    });
  });
  await expect.poll(() => popupIds(worker)).toHaveLength(2);
  await page.waitForTimeout(300);
  expect(await popups(worker)).toHaveLength(2);
  await expect(cover).toHaveCount(1);

  await focusWindow(worker, normalId);
  await expect.poll(() => popups(worker)).toEqual([]);
  await expect(cover).toHaveCount(0);
});

test('OPEN-4, CLOSE-4: a foreign popup, and what it opens, is left alone', async ({ context, page, site, worker }) => {
  await worker.evaluate(() => chrome.storage.sync.set({ autoClose: false })); // the tab gives the normal window the focus
  const { popup } = await openLinkPopup(page, worker, `${site}/one`);
  const opened = context.waitForEvent('page');
  await popup.evaluate(() => { window.open('/sign-in', '', 'width=400,height=300,left=50,top=60'); });
  const foreign = await opened;
  await foreign.evaluate(() => { window.open('/help'); });
  await expect.poll(() => tabsOf(worker, normalId)).toMatchObject([{}, { url: `${site}/help` }]);
  await page.waitForTimeout(300);
  expect(await popupIds(worker)).toHaveLength(1);
  expect(await popups(worker)).toHaveLength(2);
});

test('OPEN-4: a trigger in a popup opens another popup, with the first one as its source window', async ({ page, site, worker, options }) => {
  await options.getByRole('combobox', { name: 'Modifier' }).selectOption('Ctrl');
  await page.bringToFront();
  await page.goto(`${site}/popup.html`);
  const opened = page.context().waitForEvent('page');
  await page.click('#plain', { modifiers: ['Control'] });
  const popup = await opened;
  await expect.poll(() => popupIds(worker)).toHaveLength(1);
  const [id] = await popupIds(worker);
  await popup.goto(`${site}/popup.html`);
  await popup.click('#plain', { modifiers: ['Control'] });
  await expect.poll(async () => (await popups(worker)).map(({ url }) => url)).toEqual([`${site}/popup.html`, `${site}/target`]);
  await expect.poll(() => worker.evaluate(async () => Object.values((await chrome.storage.session.get('popups')).popups).map((popup) => popup.sourceWindowId))).toEqual([normalId, id]);
});

for (const [name, find] of Object.entries({
  'a target="_blank" link': (popup) => popup.locator('#blank'),
  'a link that gets target="_blank" from <base>': (popup) => popup.locator('#base'),
  'a link with an empty target and target="_blank" from <base>': (popup) => popup.locator('#empty'),
  'a link to a name that no frame has': (popup) => popup.locator('#named'),
  'a link that the page gives target="_blank" on the click': (popup) => popup.locator('#scripted'),
  'a target="_blank" link that stops the event': (popup) => popup.locator('#stopped'),
  'a target="_blank" SVG link': (popup) => popup.locator('#svg'),
  'a target="_blank" link in closed shadow DOM': (popup) => popup.locator('#shadow'),
})) {
  test(`OPEN-4: a plain click on ${name} navigates the popup`, async ({ page, site, worker }) => {
    const { popup, id } = await openLinkPopup(page, worker, `${site}/popup.html`);
    await find(popup).click({ position: { x: 10, y: 8 } });
    await popup.waitForURL(`${site}/target`);
    await page.waitForTimeout(300);
    expect(await windows(worker)).toMatchObject([{ id: normalId }, { id, url: `${site}/target` }]);
    expect(await tabsOf(worker, normalId)).toHaveLength(1);
  });
}

// The browser never takes "_blank", in any case, for the name of a frame.
for (const [target, selector] of [['_blank', '#blank'], ['_BLANK', '#blank'], ['_Blank', '#base']]) {
  test(`OPEN-4: a plain click on a ${selector} link with target ${target} navigates the popup, not the iframe of that name`, async ({ page, site, worker }) => {
    const { popup, id } = await openLinkPopup(page, worker, `${site}/popup.html`);
    await popup.evaluate(([target, selector]) => {
      document.querySelector(selector === '#base' ? 'base' : selector).target = target;
      document.body.insertAdjacentHTML('beforeend', `<iframe name="${target}"></iframe>`);
    }, [target, selector]);
    await popup.click(selector);
    await popup.waitForURL(`${site}/target`);
    await page.waitForTimeout(300);
    expect(await windows(worker)).toMatchObject([{ id: normalId }, { id, url: `${site}/target` }]);
    expect(await tabsOf(worker, normalId)).toHaveLength(1);
  });
}

for (const [name, html] of Object.entries({
  'a nested iframe': '<iframe srcdoc="<iframe name=help></iframe>"></iframe>',
  'an iframe in shadow DOM': '<div id="host"></div>',
})) {
  test(`OPEN-4: a plain click on a link to the name of ${name} navigates that iframe`, async ({ page, site, worker }) => {
    const { popup, id } = await openLinkPopup(page, worker, `${site}/popup.html`);
    await popup.evaluate((iframe) => {
      document.body.insertAdjacentHTML('beforeend', iframe);
      const shadow = document.getElementById('host')?.attachShadow({ mode: 'closed' });
      if (shadow) shadow.innerHTML = '<iframe name="help"></iframe>';
    }, html);
    await expect.poll(() => popup.frame('help')).toBeTruthy();
    await popup.waitForTimeout(300);
    await popup.click('#named');
    await expect.poll(() => popup.frame('help').url()).toBe(`${site}/target`);
    expect(await windows(worker)).toMatchObject([{ id: normalId }, { id, url: `${site}/popup.html` }]);
    expect(await popup.getAttribute('#named', 'target')).toBe('help');
  });
}

for (const [name, options] of Object.entries({
  'an iframe': () => ({}),
  'a cross-origin iframe': (site) => ({ origin: site.replace('localhost', '127.0.0.1') }),
  'a sandboxed iframe that may navigate the top page': () => ({ sandbox: 'allow-popups allow-top-navigation' }),
})) {
  test(`OPEN-4: a target="_blank" link in ${name} navigates the popup, once`, async ({ page, site, worker }) => {
    const { popup, id } = await openLinkPopup(page, worker, `${site}/popup.html`);
    const frame = await addFrame(popup, options(site));
    const requests = [];
    popup.on('request', (request) => { if (request.url().endsWith('/target')) requests.push(request.url()); });
    await frame.locator('#blank').click();
    await popup.waitForURL(/\/target$/);
    await page.waitForTimeout(300);
    expect(requests).toHaveLength(1);
    expect(await windows(worker)).toMatchObject([{ id: normalId }, { id, url: expect.stringMatching(/\/target$/) }]);
    expect(await tabsOf(worker, normalId)).toHaveLength(1);
  });
}

test('OPEN-4: a target="_blank" link in a sandboxed iframe that may only open tabs opens a link popup', async ({ page, site, worker }) => {
  const { popup, id } = await openLinkPopup(page, worker, `${site}/popup.html`);
  await (await addFrame(popup, { sandbox: 'allow-popups' })).locator('#blank').click();
  await expect.poll(() => popupIds(worker)).toHaveLength(2);
  expect(await popups(worker)).toMatchObject([{ id, url: `${site}/popup.html` }, { url: `${site}/target` }]);
  expect(await tabsOf(worker, normalId)).toHaveLength(1);
});

test('OPEN-4: a target="_blank" link in an iframe whose sandbox forbids both does nothing', async ({ page, site, worker }) => {
  const { popup, id } = await openLinkPopup(page, worker, `${site}/popup.html`);
  await (await addFrame(popup, { sandbox: '' })).locator('#blank').click();
  await page.waitForTimeout(300);
  expect(await windows(worker)).toMatchObject([{ id: normalId }, { id, url: `${site}/popup.html` }]);
  expect(await tabsOf(worker, normalId)).toHaveLength(1);
});

test('OPEN-4: a link whose page keeps setting target="_blank" back opens a link popup', async ({ page, site, worker }) => {
  const { popup, id } = await openLinkPopup(page, worker, `${site}/popup.html`);
  await popup.evaluate(() => {
    const link = document.getElementById('blank');
    new MutationObserver(() => { if (link.target !== '_blank') link.target = '_blank'; }).observe(link, { attributeFilter: ['target'] });
  });
  await popup.click('#blank');
  await expect.poll(() => popupIds(worker)).toHaveLength(2);
  expect(await popups(worker)).toMatchObject([{ id, url: `${site}/popup.html` }, { url: `${site}/target` }]);
  expect(await popup.getAttribute('#blank', 'target')).toBe('_blank');
});

test('OPEN-4: Enter on a target="_blank" link navigates the popup', async ({ page, site, worker }) => {
  const { popup } = await openLinkPopup(page, worker, `${site}/popup.html`);
  await popup.focus('#blank');
  await popup.keyboard.press('Enter');
  await popup.waitForURL(`${site}/target`);
  expect(await windows(worker)).toHaveLength(2);
});

test('OPEN-4: a click the page handles itself does not navigate the popup', async ({ page, site, worker }) => {
  const { popup } = await openLinkPopup(page, worker, `${site}/popup.html`);
  await popup.click('#handled');
  await expect(popup).toHaveTitle('handled');
  await page.waitForTimeout(300);
  expect(popup.url()).toBe(`${site}/popup.html`);
  expect(await popup.getAttribute('#handled', 'target')).toBe('_blank');
  expect(await tabsOf(worker, normalId)).toHaveLength(1);
});

test('OPEN-4: a click that a page in a cross-origin iframe handles itself does not navigate the popup', async ({ page, site, worker }) => {
  const { popup } = await openLinkPopup(page, worker, `${site}/popup.html`);
  await popup.evaluate(() => { window.stillHere = true; });
  const link = (await addFrame(popup, { origin: site.replace('localhost', '127.0.0.1') })).locator('#blank');
  await link.evaluate((link) => {
    link.addEventListener('click', (event) => { event.preventDefault(); link.textContent = 'handled'; });
  });
  await link.click();
  await expect(link).toHaveText('handled');
  await page.waitForTimeout(300);
  expect(await popup.evaluate(() => window.stillHere)).toBe(true);
  expect(await tabsOf(worker, normalId)).toHaveLength(1);
});

test('OPEN-4: links keep navigating the popup after it went to another page and back', async ({ page, site, worker }) => {
  const { popup } = await openLinkPopup(page, worker, `${site}/one`);
  await popup.goto(`${site.replace('localhost', '127.0.0.1')}/popup.html`);
  await ready(popup, { inPopup: true });
  await popup.click('#blank');
  await popup.waitForURL(/target$/);
  // Not goBack(): it waits for a load that a page from the back/forward cache does not have.
  await popup.evaluate(() => { setTimeout(() => history.back()); });
  await expect(popup).toHaveTitle('Popup');
  await popup.waitForTimeout(300); // the page asks again whether it is in a popup
  await popup.click('#blank');
  await popup.waitForURL(/target$/);
  expect(await windows(worker)).toHaveLength(2);
});

test('OPEN-3, OPEN-4, ACT-1: links stay in a page popup, and open tabs again once it is promoted', async ({ context, page, site, worker }) => {
  await context.newPage(); // keeps the source window open
  await page.goto(`${site}/popup.html`);
  await page.bringToFront();
  await page.keyboard.press('Alt+P');
  await expect.poll(() => popupIds(worker)).toHaveLength(1);
  await page.waitForTimeout(300);
  await page.click('#blank');
  await page.waitForURL(`${site}/target`);
  await page.goto(`${site}/popup.html`);
  await page.evaluate(() => { window.open('/two'); });
  await expect.poll(async () => (await popups(worker)).map(({ url }) => url)).toEqual([`${site}/popup.html`, `${site}/two`]);
  await expect.poll(() => worker.evaluate(async () => Object.values((await chrome.storage.session.get('popups')).popups).map(({ kind }) => kind))).toEqual(['page', 'link']);

  await page.keyboard.press('Alt+P');
  await expect.poll(() => popups(worker)).toHaveLength(1);
  await page.click('#blank');
  await expect.poll(() => tabsOf(worker, normalId)).toHaveLength(3);
  expect(page.url()).toBe(`${site}/popup.html`);
});

test('OPEN-4, POS-2, ACT-4: a popup that a page opens by script has the size saved for its site and dims that page', async ({ page, site, worker }) => {
  await worker.evaluate(() => chrome.storage.local.set({ siteSizes: { '127.0.0.1': { width: 700, height: 500 } } }));
  const { popup, id } = await openLinkPopup(page, worker, `${site}/one`);
  await popup.evaluate((url) => { window.open(url); }, `${site.replace('localhost', '127.0.0.1')}/two`);
  await expect.poll(() => popupIds(worker)).toHaveLength(2);
  const child = (await popups(worker)).find((window) => window.id !== id);
  expect(child).toMatchObject({ width: 700, height: 500 });
  const cover = popup.locator('html > [popover]');
  await expect(cover).toBeVisible();
  await worker.evaluate((childId) => chrome.windows.remove(childId), child.id);
  await expect(cover).toHaveCount(0);
});

test('OPEN-4, POS-2: a popup that a page opens by script has the size saved for its site when the address comes late', async ({ page, site, worker }) => {
  await worker.evaluate(() => chrome.storage.local.set({ siteSizes: { '127.0.0.1': { width: 700, height: 500 } } }));
  const { popup, id } = await openLinkPopup(page, worker, `${site}/one`);
  // A new tab has no address for up to some 30 ms. Hold it back longer, so that the lookup always comes first.
  // Not for the first popup: Poplet can still be looking whether that one got a page (OPEN-1).
  await worker.evaluate((openerId) => {
    const get = chrome.tabs.get.bind(chrome.tabs);
    let hiddenUntil;
    chrome.tabs.get = async (tabId) => {
      const tab = await get(tabId);
      if (tab.windowId === openerId) return tab;
      hiddenUntil ??= Date.now() + 40;
      return Date.now() < hiddenUntil ? { ...tab, url: '', pendingUrl: undefined } : tab;
    };
  }, id);
  await popup.evaluate((url) => { window.open(url); }, `${site.replace('localhost', '127.0.0.1')}/two`);
  await expect.poll(() => popupIds(worker)).toHaveLength(2);
  expect((await popups(worker)).find((window) => window.id !== id)).toMatchObject({ width: 700, height: 500 });
});

test('OPEN-4: links navigate a popup that was made from a tab', async ({ context, page, site, worker }) => {
  const { popup } = await openLinkPopup(page, worker, `${site}/one`);
  const opened = context.waitForEvent('page');
  await popup.evaluate(() => { window.open('/popup.html'); });
  const child = await opened;
  await expect.poll(() => popupIds(worker)).toHaveLength(2);
  await ready(child, { inPopup: true });
  await child.click('#blank');
  await child.waitForURL(`${site}/target`);
  expect(await windows(worker)).toHaveLength(3);
});

test('OPEN-4: a page that left a popup without reloading opens tabs again', async ({ context, page, site, worker }) => {
  const { popup, id } = await openLinkPopup(page, worker, `${site}/popup.html`);
  await worker.evaluate(async ([from, to]) => {
    const [tab] = await chrome.tabs.query({ windowId: from });
    await chrome.tabs.move(tab.id, { windowId: to, index: -1 });
    await chrome.tabs.update(tab.id, { active: true });
  }, [id, normalId]);
  await expect.poll(() => popups(worker)).toEqual([]);
  await popup.click('#blank');
  await expect.poll(() => tabsOf(worker, normalId)).toMatchObject([{}, { url: `${site}/popup.html` }, { url: `${site}/target` }]);
});

test('OPEN-4, CLOSE-4: target="_blank" opens a tab from a normal window and from a foreign popup', async ({ context, page, site, worker }) => {
  await page.goto(`${site}/popup.html`);
  let opened = context.waitForEvent('page');
  await page.click('#blank');
  await opened;
  await expect.poll(() => tabsOf(worker, normalId)).toHaveLength(2);
  opened = context.waitForEvent('page');
  await page.evaluate(() => { window.open('/popup.html', '', 'width=500,height=600'); });
  const foreign = await opened;
  await foreign.click('#blank');
  await expect.poll(() => tabsOf(worker, normalId)).toHaveLength(3);
  expect(foreign.url()).toBe(`${site}/popup.html`);
});
