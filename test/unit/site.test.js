const { test } = require('node:test');
const assert = require('node:assert/strict');
const { isBlockedSite, isOutside, siteOf } = require('../../extension/lib/site.js');

test('SITE-1: a blocked hostname covers its subdomains, and no other host that ends with the same letters', () => {
  const cases = [
    ['https://example.com', true],
    ['http://example.com:8080', true],
    ['https://www.example.com', true],
    ['https://a.b.example.com', true],
    ['https://EXAMPLE.com', true],
    ['https://www.example.com.', true],
    ['https://notexample.com', false],
    ['https://example.com.evil.test', false],
    ['https://com', false],
    ['null', false],
    ['', false],
  ];
  for (const [origin, blocked] of cases) assert.equal(isBlockedSite(['other.test', 'example.com'], [origin]), blocked, origin);
  assert.equal(isBlockedSite([], ['https://example.com']), false);
});

test('SITE-1: a blocked subdomain leaves the rest of its site alone', () => {
  assert.equal(isBlockedSite(['www.example.com'], ['https://example.com']), false);
  assert.equal(isBlockedSite(['www.example.com'], ['https://mail.example.com']), false);
});

test('SITE-1: an IP address is matched whatever the port', () => {
  assert.equal(isBlockedSite(['10.0.0.1'], ['http://10.0.0.1:3000']), true);
  assert.equal(isBlockedSite(['[::1]'], ['http://[::1]:3000']), true);
});

test('SITE-1: a frame is on a blocked site when it, or any page around it, is', () => {
  assert.equal(isBlockedSite(['example.com'], ['null', 'https://example.com']), true);
  assert.equal(isBlockedSite(['example.com'], ['https://ads.test', 'https://news.test', 'https://example.com']), true);
  assert.equal(isBlockedSite(['example.com'], ['https://ads.test', 'https://news.test']), false);
});

test('OPEN-7: an outside link goes to another hostname than the page, www. aside, and than every page around it', () => {
  const page = 'https://mail.example.com';
  for (const url of ['https://docs.example.com/', 'https://example.com/', 'https://other.test/']) assert.equal(isOutside(url, [page]), true, url);
  for (const url of ['http://mail.example.com:8080/a', 'https://www.mail.example.com/', 'https://MAIL.example.com./']) assert.equal(isOutside(url, [page]), false, url);
  assert.equal(isOutside('https://example.com/', ['https://www.example.com']), false);
  assert.equal(isOutside('https://example.com/', ['null', 'https://frame.test', 'https://example.com']), false);
  assert.equal(isOutside('https://example.com/', ['null', 'https://frame.test']), true);
});

test('SITE-1: the hostname is taken from what the user types or pastes', () => {
  const cases = {
    'example.com': 'example.com',
    '  Example.COM ': 'example.com',
    'example.com.': 'example.com',
    'example.com:8080': 'example.com',
    'example.com/path?q=1#top': 'example.com',
    'https://www.example.com:8080/path': 'www.example.com',
    '*.example.com': 'example.com',
    localhost: 'localhost',
    '10.0.0.1:3000': '10.0.0.1',
    'http://[::1]:3000/': '[::1]',
    'bücher.example': 'xn--bcher-kva.example',
  };
  for (const [text, site] of Object.entries(cases)) assert.equal(siteOf(text), site, text);
  for (const text of ['', ' ', 'two words', 'a.test, b.test', 'a.test,b.test', 'file:///C:/page.html', 'chrome://extensions', '*', '.', undefined, null, 5]) {
    assert.equal(siteOf(text), undefined, String(text));
  }
});
