// Deterministic, zero-dependency property-testing helper for node:test.
// Override the seed with PROP_SEED=<int> to reproduce or explore different runs.

const DEFAULT_SEED = Number(process.env.PROP_SEED) || 0x506f706c; // "Popl"

function createRng(seed = DEFAULT_SEED) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashSeed(base, label) {
  let h = base >>> 0;
  for (let i = 0; i < label.length; i++) h = Math.imul(h ^ label.charCodeAt(i), 16777619) >>> 0;
  return h;
}

function formatInput(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function forAll(gen, predicate, { runs = 150, seed = DEFAULT_SEED, name = '' } = {}) {
  const effectiveSeed = name ? hashSeed(seed, name) : seed;
  const next = createRng(effectiveSeed);
  for (let trial = 0; trial < runs; trial++) {
    const input = gen(next);
    try {
      predicate(input, trial);
    } catch (error) {
      throw new Error(`[seed=${effectiveSeed} trial=${trial}] ${error.message}\n  input: ${formatInput(input)}`, { cause: error });
    }
  }
}

async function forAllAsync(gen, predicate, { runs = 60, seed = DEFAULT_SEED, name = '' } = {}) {
  const effectiveSeed = name ? hashSeed(seed, name) : seed;
  const next = createRng(effectiveSeed);
  for (let trial = 0; trial < runs; trial++) {
    const input = gen(next);
    try {
      await predicate(input, trial);
    } catch (error) {
      throw new Error(`[seed=${effectiveSeed} trial=${trial}] ${error.message}\n  input: ${formatInput(input)}`, { cause: error });
    }
  }
}

const arb = {
  bool: () => (rng) => rng() < 0.5,

  int: (min, max) => (rng) => min + Math.floor(rng() * (max - min + 1)),

  pick: (items) => (rng) => items[Math.floor(rng() * items.length)],

  oneOf: (...gens) => (rng) => gens[Math.floor(rng() * gens.length)](rng),

  array: (gen, min = 0, max = 6) => (rng) => {
    const len = min + Math.floor(rng() * (max - min + 1));
    return Array.from({ length: len }, () => gen(rng));
  },

  record: (shape) => (rng) => {
    const out = {};
    for (const [k, gen] of Object.entries(shape)) out[k] = gen(rng);
    return out;
  },

  string: (alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789-_ ', min = 0, max = 16) => (rng) => {
    const len = min + Math.floor(rng() * (max - min + 1));
    let out = '';
    for (let i = 0; i < len; i++) out += alphabet[Math.floor(rng() * alphabet.length)];
    return out;
  },

  hostname: () => {
    const label = arb.string('abcdefghijklmnopqrstuvwxyz0123456789', 1, 8);
    const tld = arb.pick(['com', 'org', 'test', 'io', 'dev', 'example']);
    return (rng) => {
      const parts = 1 + Math.floor(rng() * 3);
      return [...Array.from({ length: parts }, () => label(rng)), tld(rng)].join('.');
    };
  },

  webUrl: () => {
    const scheme = arb.pick(['http', 'https']);
    const host = arb.hostname();
    const seg = arb.string('abcdefghijklmnopqrstuvwxyz0123456789-_', 1, 8);
    return (rng) => `${scheme(rng)}://${host(rng)}/${seg(rng)}`;
  },

  nonWebUrl: () => arb.pick([
    'mailto:user@example.com',
    'javascript:void(0)',
    'data:text/plain,hello',
    'blob:https://example.com/123',
    'chrome://settings',
    'edge://extensions',
    'about:blank',
    'file:///tmp/a.html',
    'ftp://example.com/file',
    '',
  ]),

  workArea: () => (rng) => ({
    left: arb.int(-2560, 1920)(rng),
    top: arb.int(-1440, 1080)(rng),
    width: arb.int(400, 2560)(rng),
    height: arb.int(400, 1600)(rng),
  }),

  protoKeys: ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__', 'isPrototypeOf', 'toLocaleString'],
};

module.exports = { DEFAULT_SEED, arb, createRng, forAll, forAllAsync };
