const { test, expect, windows, popups, popupIds, openLinkPopup, addFrame } = require('./fixtures.js');

test.beforeEach(async ({ page, site }) => {
  await page.goto(`${site}/source`);
});

// These only press Esc down: the popup can be gone before the key comes up.
test('CLOSE-2: Esc closes the popup it is pressed in and no other', async ({ page, site, worker }) => {
  const { id } = await openLinkPopup(page, worker, `${site}/one`);
  const { popup } = await openLinkPopup(page, worker, `${site}/two`);
  await popup.keyboard.down('Escape');
  await expect.poll(() => popupIds(worker)).toEqual([id]);
  await page.waitForTimeout(300);
  expect(await popups(worker)).toMatchObject([{ id }]);
});

test('CLOSE-2: Esc works from an iframe of the popup', async ({ page, site, worker }) => {
  const { popup } = await openLinkPopup(page, worker, `${site}/popup.html`);
  await (await addFrame(popup, { sandbox: '' })).locator('#link').focus();
  await popup.keyboard.down('Escape');
  await expect.poll(() => popups(worker)).toEqual([]);
});

test('CLOSE-2: Esc closes a popup after the service worker was stopped', async ({ page, site, worker, options, stopWorker }) => {
  await page.bringToFront();
  const { popup } = await openLinkPopup(page, worker, `${site}/one`);
  await stopWorker();
  await popup.keyboard.down('Escape');
  await expect.poll(() => popups(options)).toEqual([]);
});

test('CLOSE-2, CLOSE-3, ACT-1: Esc closes a page popup, but not the tab it is promoted to', async ({ context, page, worker }) => {
  await context.newPage(); // keeps the source window open
  await page.bringToFront();
  await page.keyboard.press('Alt+P');
  await expect.poll(() => popupIds(worker)).toHaveLength(1);
  await page.keyboard.press('Alt+P');
  await expect.poll(() => popups(worker)).toEqual([]);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  expect(page.isClosed()).toBe(false);

  await page.keyboard.press('Alt+P');
  await expect.poll(() => popupIds(worker)).toHaveLength(1);
  // The page hears that it is in a popup just after the popup is on record.
  await page.waitForTimeout(300);
  await page.keyboard.down('Escape');
  await expect.poll(() => popups(worker)).toEqual([]);
  expect(page.isClosed()).toBe(true);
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
  'it closes a dialog': (popup) => popup.evaluate(() => {
    document.body.insertAdjacentHTML('beforeend', '<dialog><button>OK</button></dialog>');
    document.querySelector('dialog').showModal();
  }),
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
  'it closes a popover in shadow DOM': (popup) => popup.evaluate(() => {
    const root = document.body.appendChild(document.createElement('div')).attachShadow({ mode: 'open' });
    root.innerHTML = '<div popover>Menu</div>';
    root.querySelector('[popover]').showPopover();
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
  await popup.keyboard.down('Escape');
  await expect.poll(() => popups(worker)).toEqual([]);
});

test('CLOSE-2: Esc closes the popup when a modal dialog in it does not close on Esc', async ({ page, site, worker }) => {
  const { popup } = await openLinkPopup(page, worker, `${site}/one`);
  await popup.evaluate(() => {
    document.body.insertAdjacentHTML('beforeend', '<dialog closedby="None"><button>OK</button></dialog>');
    document.querySelector('dialog').showModal();
  });
  await popup.keyboard.down('Escape');
  await expect.poll(() => popups(worker)).toEqual([]);
});

for (const closedby of ['closerequest', 'any']) {
  test(`CLOSE-2: Esc closes a modal dialog with closedby="${closedby}" and not the popup`, async ({ page, site, worker }) => {
    const { popup } = await openLinkPopup(page, worker, `${site}/one`);
    await popup.evaluate((value) => {
      document.body.insertAdjacentHTML('beforeend', `<dialog closedby="${value}"><button>OK</button></dialog>`);
      document.querySelector('dialog').showModal();
    }, closedby);
    await popup.keyboard.down('Escape');
    await expect(popup.locator('dialog')).toBeHidden();
    await page.waitForTimeout(300);
    expect(await popups(worker)).toHaveLength(1);
  });
}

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
