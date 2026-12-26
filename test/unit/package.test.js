const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '../../extension');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const sources = fs.readdirSync(root, { recursive: true }).filter((name) => /\.(js|html|css)$/.test(name));

test('SET-2: the extension asks for no permission beyond those the PRD names', () => {
  const allowed = ['contextMenus', 'storage', 'system.display'];
  assert.deepEqual(manifest.permissions.filter((name) => !allowed.includes(name)), []);
  assert.deepEqual(manifest.host_permissions, ['<all_urls>']);
});

test('SET-2: no source file can make a network request', () => {
  for (const name of sources) {
    const text = fs.readFileSync(path.join(root, name), 'utf8');
    assert.doesNotMatch(text, /\bfetch\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|(src|href)="(https?:)?\/\//, name);
  }
});

// Chrome sends a change to every frame that listens for it. storage.onChanged also fires for the saved popup sizes in
// storage.local, which change at each resize: listen to the one area that is needed.
test('POS-2: no source file listens for changes of every storage area', () => {
  for (const name of sources) {
    assert.doesNotMatch(fs.readFileSync(path.join(root, name), 'utf8'), /storage\.onChanged\.addListener/, name);
  }
});

// A new Chromium profile without newProfile() counts as a failed sign-in, and ten of them lock the Windows account.
test('only fixtures.js starts a browser, and with newProfile()', () => {
  const tests = path.join(__dirname, '../e2e');
  const starts = fs.readdirSync(tests).filter((name) => name.endsWith('.js')).flatMap((name) => (
    fs.readFileSync(path.join(tests, name), 'utf8').match(/\blaunch\w*\(.*|\bprofile = newProfile.*/g) ?? []).map((line) => [name, line]));
  assert.deepEqual(starts, [
    ['fixtures.js', 'profile = newProfile();'],
    ['fixtures.js', 'launchPersistentContext(profile, {'],
  ]);
});

test('PRD: no runtime dependencies', () => {
  const { dependencies } = JSON.parse(fs.readFileSync(path.join(__dirname, '../../package.json'), 'utf8'));
  assert.equal(dependencies, undefined);
});
