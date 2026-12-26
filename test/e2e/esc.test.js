const { test, expect, windows, popups, popupIds, openLinkPopup, closeWithEsc, addFrame, ready } = require('./fixtures.js');

test.beforeEach(async ({ page, site }) => {
  await page.goto(`${site}/source`);
});

// These only press Esc down: the popup can be gone before the key comes up.
test('CLOSE-2: Esc closes the popup it is pressed in and no other', async ({ page, site, worker }) => {
  const { id } = await openLinkPopup(page, worker, `${site}/one`);
  const { popup } = await openLinkPopup(page, worker, `${site}/two`);
  await closeWithEsc(popup);
  await expect.poll(() => popupIds(worker)).toEqual([id]);
  await page.waitForTimeout(300);
  expect(await popups(worker)).toMatchObject([{ id }]);
});

test('CLOSE-2: Esc works from an iframe of the popup', async ({ page, site, worker }) => {
  const { popup } = await openLinkPopup(page, worker, `${site}/popup.html`);
  await (await addFrame(popup, { sandbox: '' })).locator('#link').focus();
  await closeWithEsc(popup);
  await expect.poll(() => popups(worker)).toEqual([]);
});

test('CLOSE-2: Esc closes a popup after the service worker was stopped', async ({ page, site, worker, options, stopWorker }) => {
  await page.bringToFront();
  const { popup } = await openLinkPopup(page, worker, `${site}/one`);
  await stopWorker();
  await closeWithEsc(popup);
  await expect.poll(() => popups(options)).toEqual([]);
});

// Counts the empty messages that keep the service worker running. The answer comes when the last one had the time to arrive.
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

for (const [name, use] of Object.entries({
  'moving the pointer': (popup) => popup.mouse.move(50, 60),
  'the wheel': (popup) => popup.mouse.wheel(0, 100),
  'a key': (popup) => popup.keyboard.press('ArrowDown'),
  'moving the pointer in an iframe': async (popup, frame) => frame.locator('#link').hover(),
})) {
  test(`CLOSE-2: ${name} in a popup starts a stopped service worker, before Esc needs it`, async ({ page, site, worker, stopWorker }) => {
    const { popup, id } = await openLinkPopup(page, worker, `${site}/popup.html`);
    const frame = name.endsWith('iframe') && await addFrame(popup, { origin: site.replace('localhost', '127.0.0.1') });
    await stopWorker();
    await use(popup, frame);
    // On a stopped worker this would wait forever.
    expect(await popups(worker)).toMatchObject([{ id }]);
    await closeWithEsc(popup);
    await expect.poll(() => popups(worker)).toEqual([]);
  });
}

test('CLOSE-2: a popup that is in use wakes the service worker only now and then, and one that scrolls by itself never', async ({ page, site, worker }) => {
  const { popup } = await openLinkPopup(page, worker, `${site}/one`);
  const wakes = await countWakes(page, worker);
  await popup.evaluate(() => {
    document.body.style.height = '9000px';
    for (let step = 1; step <= 10; step++) setTimeout(() => scrollTo(0, step * 50), step * 20);
  });
  await expect.poll(() => popup.evaluate(() => scrollY)).toBe(500);
  expect(await wakes()).toBe(0);
  for (let step = 0; step < 20; step++) await popup.mouse.move(50 + step, 60);
  await popup.mouse.wheel(0, 100);
  await popup.keyboard.press('a');
  expect(await wakes()).toBe(1);
});

test('CLOSE-2, CLOSE-4: a page in a tab or in a foreign popup wakes nothing', async ({ context, page, worker }) => {
  const opened = context.waitForEvent('page');
  await page.evaluate(() => { window.open('/sign-in', '', 'width=400,height=300'); });
  const foreign = await opened;
  await foreign.waitForURL(/sign-in$/);
  await ready(foreign);
  const wakes = await countWakes(page, worker);
  for (const other of [foreign, page]) {
    await other.mouse.move(50, 60);
    await other.keyboard.press('a');
  }
  expect(await wakes()).toBe(0);
});

test('CLOSE-2, CLOSE-3, ACT-1: Esc does not close the tab a page popup is promoted to', async ({ context, page, worker }) => {
  await context.newPage(); // keeps the source window open
  await page.bringToFront();
  await page.keyboard.press('Alt+P');
  await expect.poll(() => popupIds(worker)).toHaveLength(1);
  await page.keyboard.press('Alt+P');
  await expect.poll(() => popups(worker)).toEqual([]);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  expect(page.isClosed()).toBe(false);
});

test('CLOSE-2: Esc can be turned off', async ({ page, site, worker, options }) => {
  await page.bringToFront();
  const { popup } = await openLinkPopup(page, worker, `${site}/one`);
  await options.getByLabel('Esc closes').uncheck();
  await popup.bringToFront();
  await popup.keyboard.down('Escape');
  await page.waitForTimeout(300);
  expect(await popups(worker)).toHaveLength(1);
});

// Each prepares the page of a popup so that the next Esc is not meant for the popup.
for (const [name, prepare] of Object.entries({
  'the page handles the key in a listener that runs last': (popup) => popup.evaluate(() => {
    addEventListener('keydown', (event) => event.preventDefault());
  }),
  'the page stops the key in a listener that runs last': (popup) => popup.evaluate(() => {
    addEventListener('keydown', (event) => event.stopPropagation());
  }),
  'the page stops the key': (popup) => popup.evaluate(() => {
    document.body.addEventListener('keydown', (event) => event.stopPropagation());
  }),
  // As to ask about unsaved changes. The browser lets a page do that only after a click in it.
  'the page keeps its modal dialog open': async (popup) => {
    await popup.evaluate(() => {
      document.body.insertAdjacentHTML('beforeend', '<dialog oncancel="event.preventDefault()"><button>OK</button></dialog>');
      document.querySelector('dialog').showModal();
    });
    await popup.click('button');
  },
  'it closes a popover': (popup) => popup.evaluate(() => {
    document.body.insertAdjacentHTML('beforeend', '<div popover>Menu</div>');
    document.querySelector('[popover]').showPopover();
  }),
  'it closes a dialog that is not modal': (popup) => popup.evaluate(() => {
    document.body.insertAdjacentHTML('beforeend', '<dialog closedby="any">Menu</dialog>');
    document.querySelector('dialog').show();
  }),
  'the page closes its dialog itself': (popup) => popup.evaluate(() => {
    document.body.insertAdjacentHTML('beforeend', '<dialog><button>OK</button></dialog>');
    const dialog = document.querySelector('dialog');
    dialog.showModal();
    document.addEventListener('keydown', () => dialog.close());
  }),
  'the page hides its manual popover itself': (popup) => popup.evaluate(() => {
    document.body.insertAdjacentHTML('beforeend', '<div popover="manual">Menu</div>');
    const popover = document.querySelector('[popover]');
    popover.showPopover();
    document.addEventListener('keydown', () => popover.hidePopover());
  }),
  'the page removes its open dialog itself': (popup) => popup.evaluate(() => {
    document.body.insertAdjacentHTML('beforeend', '<dialog open>Menu</dialog>');
    document.addEventListener('keydown', () => document.querySelector('dialog').remove());
  }),
  'it closes a dialog in nested shadow DOM': (popup) => popup.evaluate(() => {
    const outer = document.body.appendChild(document.createElement('div')).attachShadow({ mode: 'closed' });
    outer.innerHTML = '<p></p>';
    const inner = outer.querySelector('p').attachShadow({ mode: 'open' });
    inner.innerHTML = '<dialog><button>OK</button></dialog>';
    inner.querySelector('dialog').showModal();
  }),
  'it closes the picker of a customizable select': async (popup) => {
    await popup.evaluate(() => {
      document.body.insertAdjacentHTML('beforeend', '<style>select, ::picker(select) { appearance: base-select }</style><select><option>A<option>B</select>');
    });
    await popup.click('select');
    await expect.poll(() => popup.evaluate(() => document.querySelector('select').matches(':open'))).toBe(true);
  },
  'an input method is composing': async (popup) => {
    await popup.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<input>'));
    await popup.focus('input');
    const session = await popup.context().newCDPSession(popup);
    await session.send('Input.imeSetComposition', { text: 'n', selectionStart: 1, selectionEnd: 1 });
  },
  'the page is in fullscreen': async (popup) => {
    await popup.evaluate(() => document.addEventListener('click', () => document.body.requestFullscreen()));
    await popup.click('h1');
    await expect.poll(() => popup.evaluate(() => Boolean(document.fullscreenElement))).toBe(true);
  },
  'it is held down': (popup) => popup.evaluate(() => {
    addEventListener('keydown', (event) => event.stopImmediatePropagation(), { capture: true, once: true });
  }).then(() => popup.keyboard.down('Escape')),
  'another key is held with it': (popup) => popup.keyboard.down('Shift'),
})) {
  test(`CLOSE-2: Esc leaves the popup open when ${name}`, async ({ page, site, worker }) => {
    const { popup } = await openLinkPopup(page, worker, `${site}/one`);
    await prepare(popup);
    await popup.keyboard.down('Escape');
    await page.waitForTimeout(300);
    expect(await popups(worker)).toHaveLength(1);
  });
}

test('CLOSE-2: Esc closes the popup when a dialog in it is closed or does not close on Esc', async ({ page, site, worker }) => {
  const { popup } = await openLinkPopup(page, worker, `${site}/one`);
  await popup.evaluate(() => {
    document.body.insertAdjacentHTML('beforeend', '<dialog closedby="any">Closed</dialog><dialog open>Stays</dialog>');
  });
  await closeWithEsc(popup);
  await expect.poll(() => popups(worker)).toEqual([]);
});

test('CLOSE-2: Esc closes the popup when a modal dialog in it does not close on Esc', async ({ page, site, worker }) => {
  const { popup } = await openLinkPopup(page, worker, `${site}/one`);
  await popup.evaluate(() => {
    document.body.insertAdjacentHTML('beforeend', '<dialog closedby="None"><button>OK</button></dialog>');
    document.querySelector('dialog').showModal();
  });
  await closeWithEsc(popup);
  await expect.poll(() => popups(worker)).toEqual([]);
});

test('CLOSE-2: Esc closes a modal dialog with closedby="any" and not the popup', async ({ page, site, worker }) => {
  const { popup } = await openLinkPopup(page, worker, `${site}/one`);
  await popup.evaluate(() => {
    document.body.insertAdjacentHTML('beforeend', '<dialog closedby="any"><button>OK</button></dialog>');
    document.querySelector('dialog').showModal();
  });
  await popup.keyboard.down('Escape');
  await expect(popup.locator('dialog')).toBeHidden();
  await page.waitForTimeout(300);
  expect(await popups(worker)).toHaveLength(1);
});

test('CLOSE-4: a request to close a window that is not a recorded popup is ignored', async ({ page, worker }) => {
  await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({});
    chrome.runtime.onMessage.dispatch({ type: 'closePopup' }, { tab }, () => {});
  });
  await page.waitForTimeout(300);
  expect(await windows(worker)).toHaveLength(1);
});

test('CLOSE-2, CLOSE-4: Esc does nothing in a foreign popup or a normal window', async ({ context, page, worker }) => {
  const opened = context.waitForEvent('page');
  await page.evaluate(() => { window.open('/sign-in', '', 'width=400,height=300'); });
  const foreign = await opened;
  await foreign.waitForURL(/sign-in$/);
  await foreign.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  expect(await windows(worker)).toHaveLength(2);
});
