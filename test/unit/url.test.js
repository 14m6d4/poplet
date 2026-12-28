const { test } = require('node:test');
const assert = require('node:assert/strict');
const { engineError, engineUrl, isSearchable, isWebUrl, menuTitle, withoutTracking } = require('../../extension/lib/url.js');

const template = 'https://example.com/?q=%s';

test('ENG-1: the text is percent-encoded and arrives unchanged', () => {
  const text = 'C# & C++ 100% $&';
  const url = engineUrl(template, text);
  assert.equal(url, 'https://example.com/?q=C%23%20%26%20C%2B%2B%20100%25%20%24%26');
  assert.equal(new URL(url).searchParams.get('q'), text);
  assert.equal(engineUrl(template, "$' $$ %s"), "https://example.com/?q=%24'%20%24%24%20%25s");
});

test('ENG-1, KEY-1: spaces and the bullets of a password field are not text to search', () => {
  for (const text of ['words', ' a ', 'two • bullets']) assert.equal(isSearchable(text), true, text);
  for (const text of ['', '  ', '•••••••', ' ••• ', undefined]) assert.equal(isSearchable(text), false, String(text));
});

test('ENG-1: every %s of a URL gets the text', () => {
  assert.equal(engineUrl('https://example.com/%s?q=%s', 'a b'), 'https://example.com/a%20b?q=a%20b');
});

test('ENG-1: half of a character, as a selection can cut one, does not stop the search', () => {
  assert.equal(engineUrl(template, 'a' + String.fromCharCode(0xd83d)), 'https://example.com/?q=a%EF%BF%BD');
});

test('ENG-1: an engine without a name, without %s or with a URL that is not HTTP(S) cannot be saved', () => {
  assert.equal(engineError({ name: 'Example', url: template }), undefined);
  assert.equal(engineError({ name: 'Local', url: 'http://localhost:8080/%s' }), undefined);
  assert.match(engineError({ name: ' ', url: template }), /needs a name/);
  assert.match(engineError({ name: 'Example', url: 'https://example.com/' }), /needs %s/);
  for (const url of ['ftp://example.com/%s', 'javascript:alert("%s")', 'example.com/?q=%s', '%s']) {
    assert.match(engineError({ name: 'Example', url }), /http:.. or https:../, url);
  }
  for (const url of ['https://%s.example.com/', 'HTTPS://%s', 'https://two words.example.com/%s', 'http://example.com:%s/']) {
    assert.match(engineError({ name: 'Example', url }), /needs a valid address/, url);
  }
  for (const engine of [{}, { name: 5, url: template }, { name: 'Example', url: 5 }]) {
    assert.equal(typeof engineError(engine), 'string', JSON.stringify(engine));
  }
});

test('OPEN-5: tracking parameters go, and the rest of the address stays as it is written', () => {
  const cases = {
    'https://a.test/?utm_source=x&id=1&UTM_Medium=y&fbclid=z': 'https://a.test/?id=1',
    'https://a.test/page?gclid=1#part?utm_source=x': 'https://a.test/page#part?utm_source=x',
    'https://a.test/?q=a%20b+c&empty&x=%7e&utm_id=1&q=2': 'https://a.test/?q=a%20b+c&empty&x=%7e&q=2',
  };
  for (const [url, stripped] of Object.entries(cases)) assert.equal(withoutTracking(url), stripped, url);
  for (const url of ['https://a.test/', 'https://a.test/?', 'https://a.test/?utm=1&my_utm_source=2&ref=utm_source', 'https://a.test/utm_source=x', 'https://a.test/#?fbclid=1']) {
    assert.equal(withoutTracking(url), url);
  }
});

test('ENG-1: a name in the context menu keeps every & and %s it has', () => {
  assert.equal(menuTitle('Q&A && %s 100% %s'), 'Q&&A &&&& %\u{2060}s 100% %\u{2060}s');
});

test('OPEN-2: only http and https targets open', () => {
  for (const url of ['http://example.com/', 'https://example.com/a?b#c']) assert.equal(isWebUrl(url), true, url);
  for (const url of ['mailto:a@example.com', 'javascript:alert(1)', 'data:text/html,hi', 'blob:https://example.com/1', 'ftp://example.com/', '/relative', '', undefined]) {
    assert.equal(isWebUrl(url), false, String(url));
  }
});
