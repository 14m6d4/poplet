const { test } = require('node:test');
const assert = require('node:assert/strict');
const { arb, forAll, forAllAsync } = require('./prop.js');
const { engineError, engineUrl, isSearchable, isWebUrl, menuTitle, withoutTracking } = require('../../extension/lib/url.js');
const { isBlockedSite, isOutside, siteOf } = require('../../extension/lib/site.js');
const { SETTINGS, parseSettings, readSettings } = require('../../extension/lib/settings.js');
const { actionOf, hotkeyOf, sharedHotkey, startsHotkey } = require('../../extension/lib/hotkey.js');
const { displayOf, halfOf, isResize, moveInside, place } = require('../../extension/lib/placement.js');
const { updateStored } = require('../../extension/lib/state.js');

const POSITIONS = ['pointer', 'centre', 'top', 'bottom', 'left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right'];
const TRACKING_PARAMS = [
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'UTM_CONTENT',
  'fbclid', 'gclid', 'gclsrc', 'gbraid', 'wbraid', 'dclid', 'msclkid',
  'yclid', 'ttclid', 'twclid', 'igshid', 'igsh', 'mc_cid', 'mc_eid',
  'mkt_tok', '_hsenc', '_hsmi', 'vero_id', 'oly_anon_id', 'oly_enc_id', '_openstat',
];

// --- url.js ---

// Covers 1c9a74d: show & and %s of an engine name in the context menu
test('prop (1c9a74d): menuTitle escapes every & and %s losslessly', () => {
  const token = arb.pick(['&', '&&', '%s', '%S', '%%', 'Q&A', 'Find %s', ' ', 'a', '1', '📌']);
  forAll(arb.array(token, 0, 12), (tokens) => {
    const name = tokens.join('');
    const title = menuTitle(name);
    assert.equal(title.includes('%s'), false);
    // Unescaping && -> & and removing word joiner recovers the exact original name.
    assert.equal(title.replaceAll('\u{2060}', '').replaceAll('&&', '&'), name);
  }, { name: 'menuTitle' });
});

// Covers acbe69d: never search what a password field gives
test('prop (acbe69d): isSearchable rejects any whitespace/bullet-only string and accepts any real text', () => {
  const blankChar = arb.pick([' ', '\t', '\n', '\r', '\u00a0', '•']);
  const realChar = arb.string('abcdefghijklmnopqrstuvwxyz0123456789C#+$&%?!📌', 1, 1);
  forAll(arb.record({
    blanks: arb.array(blankChar, 0, 12),
    extra: arb.oneOf(() => '', realChar),
    after: arb.array(blankChar, 0, 6),
  }), ({ blanks, extra, after }) => {
    const text = blanks.join('') + extra + after.join('');
    assert.equal(isSearchable(text), extra !== '');
  }, { name: 'isSearchable' });
});

// Covers be19ba3: say why an engine with an invalid host is refused
test('prop (be19ba3): engineError classifies missing name, missing %s, bad scheme, and bad HTTP(S) host', () => {
  const gen = arb.record({
    name: arb.oneOf(() => '', () => '   ', arb.string('abc ', 1, 8)),
    url: arb.oneOf(
      () => 'https://example.test/?q=%s',
      () => 'http://sub.example.test/%s/search?x=%s',
      () => 'https://bad host/?q=%s',
      () => 'http://[::1/?q=%s',
      () => 'ftp://example.test/?q=%s',
      () => 'javascript:%s',
      () => 'https://example.test/no-placeholder',
      () => '',
    ),
  });
  forAll(gen, (engine) => {
    const err = engineError(engine);
    const valid = engine.name.trim().length > 0 && engine.url.includes('%s') && isWebUrl(engine.url);
    assert.equal(err === undefined, valid);
    if (!valid && engine.name.trim() && engine.url.includes('%s')) {
      if (/^https?:\/\//i.test(engine.url)) assert.match(err, /valid address/);
      else assert.match(err, /http:\/\/ or https:\/\//);
    }
  }, { name: 'engineError' });
});

test('prop (ENG-1): engineUrl replaces every %s safely without regex replacement expansion', () => {
  const textGen = arb.oneOf(
    arb.string('abcXYZ0123 #$&%+=?/', 1, 16),
    () => '$& $` $\' $$ %s',
    () => 'hi\uD800there', // lone surrogate
  );
  forAll(arb.record({
    host: arb.hostname(),
    slots: arb.int(1, 4),
    text: textGen,
  }), ({ host, slots, text }) => {
    const template = `https://${host}/` + Array.from({ length: slots }, (_, i) => `p${i}=%s`).join('&');
    const encoded = encodeURIComponent(text.trim().toWellFormed());
    const expected = `https://${host}/` + Array.from({ length: slots }, (_, i) => `p${i}=${encoded}`).join('&');
    assert.equal(engineUrl(template, text), expected);
  }, { name: 'engineUrl' });
});

test('prop (OPEN-5): withoutTracking removes tracking params, preserves raw encoding of others, and is idempotent', () => {
  const safeKey = arb.pick(['q', 'page', 'id', 'sort', 'ref', 'utm', 'fb', 'a']);
  const rawVal = arb.pick(['a%20b', 'a+b', '100%25', 'x=y', '', 'foo']);
  const gen = arb.record({
    base: arb.webUrl(),
    params: arb.array(arb.oneOf(
      arb.record({ tracking: () => true, k: arb.pick(TRACKING_PARAMS), v: rawVal }),
      arb.record({ tracking: () => false, k: safeKey, v: rawVal }),
    ), 0, 10),
    hash: arb.pick(['', '#top', '#utm_source=keep']),
  });
  forAll(gen, ({ base, params, hash }) => {
    const query = params.map(({ k, v }) => `${k}=${v}`).join('&');
    const url = `${base}${query ? `?${query}` : ''}${hash}`;
    const cleaned = withoutTracking(url);
    const expectedQuery = params.filter((p) => !p.tracking).map(({ k, v }) => `${k}=${v}`).join('&');
    assert.equal(cleaned, `${base}${expectedQuery ? `?${expectedQuery}` : ''}${hash}`);
    assert.equal(withoutTracking(cleaned), cleaned);
  }, { name: 'withoutTracking' });
});

// --- site.js ---

test('prop (SITE-1, OPEN-7): siteOf is idempotent, isBlockedSite covers subdomains only, and isOutside ignores www', () => {
  const prefix = arb.string('abcdefghijklmnopqrstuvwxyz0123456789', 1, 5);
  forAll(arb.record({
    host: arb.hostname(),
    sub: prefix,
    lookalike: prefix,
    scheme: arb.pick(['', 'http://', 'https://', '*.']),
  }), ({ host, sub, lookalike, scheme }) => {
    const parsed = siteOf(`${scheme}${host}/path?x=1`);
    assert.equal(parsed, host);
    assert.equal(siteOf(parsed), parsed);
    assert.equal(isBlockedSite([parsed], [`https://${host}`]), true);
    assert.equal(isBlockedSite([parsed], [`https://${sub}.${host}`]), true);
    assert.equal(isBlockedSite([parsed], [`https://${lookalike}${host}`]), false);

    assert.equal(isOutside(`https://www.${host}/p`, [`https://${host}`]), false);
    assert.equal(isOutside(`https://${host}/p`, [`https://www.${host}`]), false);
    assert.equal(isOutside(`https://${lookalike}.${host}/p`, [`https://${host}`]), true);
  }, { name: 'site' });
});

// --- placement.js ---

// Covers d537751: centre a popup opened by keyboard on the source display, plus POS-1, POS-2, ACT-5
test('prop (POS-1, d537751): place always fits inside workArea, avoids pointer when room exists, and centres without pointer', () => {
  const gen = arb.record({
    workArea: arb.workArea(),
    size: arb.record({ width: arb.int(200, 3000), height: arb.int(200, 2000) }),
    position: arb.pick(POSITIONS),
    hasPointer: arb.bool(),
    pointerFracX: (r) => r(),
    pointerFracY: (r) => r(),
  });

  forAll(gen, ({ workArea, size, position, hasPointer, pointerFracX, pointerFracY }) => {
    const pointer = hasPointer
      ? {
          x: workArea.left + Math.floor(pointerFracX * workArea.width),
          y: workArea.top + Math.floor(pointerFracY * workArea.height),
        }
      : undefined;
    const rect = place(workArea, size, position, pointer);

    // Always contained inside workArea with integer coordinates.
    assert.equal(Number.isInteger(rect.left), true);
    assert.equal(Number.isInteger(rect.top), true);
    assert.ok(rect.left >= workArea.left);
    assert.ok(rect.top >= workArea.top);
    assert.ok(rect.left + rect.width <= workArea.left + workArea.width);
    assert.ok(rect.top + rect.height <= workArea.top + workArea.height);
    assert.equal(rect.width, Math.min(size.width, workArea.width));
    assert.equal(rect.height, Math.min(size.height, workArea.height));

    // Without pointer (keyboard click), 'pointer' position matches 'centre'.
    if (!pointer && position === 'pointer') {
      assert.deepEqual(rect, place(workArea, size, 'centre', undefined));
    }

    // With pointer and room beside it, popup does not cover the pointer.
    if (pointer && position === 'pointer') {
      const gap = 10;
      const roomHoriz = pointer.x + gap + rect.width <= workArea.left + workArea.width
        || pointer.x - gap - rect.width >= workArea.left;
      const roomVert = pointer.y + gap + rect.height <= workArea.top + workArea.height
        || pointer.y - gap - rect.height >= workArea.top;
      if (roomHoriz || roomVert) {
        const covers = pointer.x >= rect.left && pointer.x < rect.left + rect.width
          && pointer.y >= rect.top && pointer.y < rect.top + rect.height;
        assert.equal(covers, false);
      }
    }
  }, { name: 'place', runs: 300 });
});

test('prop (POS-1, POS-2, ACT-5): moveInside is idempotent, halfOf fits workArea, and isResize ignores snaps/states/1px drift', () => {
  const gen = arb.record({
    workArea: arb.workArea(),
    rect: arb.record({
      left: arb.int(-4000, 4000),
      top: arb.int(-3000, 3000),
      width: arb.int(200, 3000),
      height: arb.int(200, 2000),
    }),
    before: arb.record({ width: arb.int(200, 2000), height: arb.int(200, 1500) }),
    dw: arb.int(-200, 200),
    dh: arb.int(-200, 200),
    state: arb.pick(['normal', 'maximized', 'minimized', 'fullscreen']),
  });

  forAll(gen, ({ workArea, rect, before, dw, dh, state }) => {
    const moved = moveInside(workArea, rect);
    assert.ok(moved.left >= workArea.left);
    assert.ok(moved.top >= workArea.top);
    assert.ok(moved.left + moved.width <= workArea.left + workArea.width);
    assert.ok(moved.top + moved.height <= workArea.top + workArea.height);
    assert.deepEqual(moveInside(workArea, moved), moved);

    const half = halfOf(workArea, rect);
    assert.ok(half.left >= workArea.left);
    assert.ok(half.left + half.width <= workArea.left + workArea.width);
    assert.equal(half.top, workArea.top);
    assert.equal(half.height, workArea.height);

    const after = { width: Math.max(200, before.width + dw), height: Math.max(200, before.height + dh), state };
    const resized = isResize(before, after, workArea);
    if (state !== 'normal') assert.equal(resized, false);
    if (Math.abs(after.width - before.width) <= 1 && Math.abs(after.height - before.height) <= 1) assert.equal(resized, false);
    if (after.height >= workArea.height && after.height !== before.height) assert.equal(resized, false);

    // displayOf always returns one of the supplied displays.
    const displays = [
      { bounds: workArea, workArea },
      { bounds: { left: workArea.left + workArea.width, top: workArea.top, width: 1280, height: 720 }, workArea: { left: workArea.left + workArea.width, top: workArea.top, width: 1280, height: 720 } },
    ];
    assert.ok(displays.includes(displayOf(displays, rect)));
  }, { name: 'placement-helpers', runs: 250 });
});

// --- hotkey.js & settings.js ---

test('prop (KEY-1): every hotkey produced by hotkeyOf is a valid setting and never matches AltGr', () => {
  const keyCodes = [
    { key: 'a', code: 'KeyA' },
    { key: 'z', code: 'KeyZ' },
    { key: 'P', code: 'KeyP' },
    { key: '5', code: 'Digit5' },
    { key: 'π', code: 'KeyP' }, // Alt/layout character where code is used
    { key: 'F1', code: 'F1' },
    { key: 'F12', code: 'F12' },
    { key: 'Control', code: 'ControlLeft' },
    { key: 'Alt', code: 'AltLeft' },
    { key: 'Meta', code: 'MetaLeft' },
    { key: 'Shift', code: 'ShiftLeft' },
    { key: 'Enter', code: 'Enter' },
    { key: 'Escape', code: 'Escape' },
    { key: '', code: '' },
  ];
  const gen = arb.record({
    pair: arb.pick(keyCodes),
    ctrlKey: arb.bool(),
    altKey: arb.bool(),
    metaKey: arb.bool(),
    shiftKey: arb.bool(),
    altGraph: arb.bool(),
  });

  forAll(gen, ({ pair, altGraph, ...mods }) => {
    const ev = { ...pair, ...mods };
    const h = hotkeyOf({ ...ev, getModifierState: (m) => m === 'AltGraph' && altGraph });
    if (altGraph || (ev.ctrlKey && ev.altKey)) {
      assert.equal(h, undefined);
      return;
    }
    if (h !== undefined) {
      assert.equal(SETTINGS.hotkeyToggle.isValid(h), true);
      const settings = readSettings({ hotkeyToggle: h, hotkeySearch: '', hotkeyPin: '', hotkeyReopen: '' });
      assert.equal(actionOf(settings, h), 'hotkeyToggle');
      if (ev.ctrlKey) assert.equal(startsHotkey(settings, 'Control'), true);
      if (ev.altKey) assert.equal(startsHotkey(settings, 'Alt'), true);
      if (ev.metaKey) assert.equal(startsHotkey(settings, 'Meta'), true);
      assert.equal(sharedHotkey(settings), undefined);
    }
  }, { name: 'hotkey', runs: 300 });
});

test('prop (SET-1, SET-4): readSettings isolates invalid values per key and parseSettings round-trips valid exports', () => {
  const badValue = arb.pick([null, undefined, 123, 'bad', {}, [], -5, 99999, NaN, true]);
  const keys = Object.keys(SETTINGS);
  forAll(arb.record({
    corrupted: arb.array(arb.record({ key: arb.pick(keys), val: badValue }), 0, 8),
    goodWidth: arb.int(200, 2400),
    goodDim: arb.int(0, 100),
  }), ({ corrupted, goodWidth, goodDim }) => {
    const stored = { defaultWidth: goodWidth, dimAmount: goodDim };
    for (const { key, val } of corrupted) stored[key] = val;
    const read = readSettings(stored);

    for (const key of keys) {
      assert.equal(SETTINGS[key].isValid(read[key]), true);
      if (SETTINGS[key].isValid(stored[key])) assert.deepEqual(read[key], stored[key]);
      else assert.deepEqual(read[key], SETTINGS[key].fallback);
    }

    const parsed = parseSettings(JSON.stringify(read));
    assert.deepEqual(parsed.invalid, []);
    assert.deepEqual(parsed.values, read);
  }, { name: 'settings', runs: 200 });
});

// --- state.js ---

test('prop (state): concurrent updateStored calls preserve all successful updates despite thrown errors', async () => {
  await forAllAsync(arb.array(arb.record({ delta: arb.int(1, 5), fail: arb.bool() }), 1, 12), async (ops) => {
    const store = {};
    const area = {
      async get(k) { return k in store ? { [k]: structuredClone(store[k]) } : {}; },
      async set(obj) { Object.assign(store, structuredClone(obj)); },
    };
    const chains = new Map();
    const locks = {
      request(name, fn) {
        const prev = chains.get(name) ?? Promise.resolve();
        const next = prev.then(() => fn());
        chains.set(name, next.catch(() => {}));
        return next;
      },
    };

    const settled = await Promise.allSettled(ops.map(({ delta, fail }) => updateStored(area, 'sum', 0, (n) => {
      if (fail) throw new Error('boom');
      return n + delta;
    }, locks)));

    const expected = ops.filter((o) => !o.fail).reduce((acc, o) => acc + o.delta, 0);
    assert.equal(store.sum ?? 0, expected);
    assert.equal(settled.filter((r) => r.status === 'rejected').length, ops.filter((o) => o.fail).length);
  }, { name: 'updateStored', runs: 60 });
});
