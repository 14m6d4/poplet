const { test } = require('node:test');
const assert = require('node:assert/strict');
const { isWebUrl } = require('../../extension/lib/url.js');

test('OPEN-2: only http and https targets open', () => {
  for (const url of ['http://example.com/', 'https://example.com/a?b#c']) assert.equal(isWebUrl(url), true, url);
  for (const url of ['mailto:a@example.com', 'javascript:alert(1)', 'data:text/html,hi', 'blob:https://example.com/1', 'ftp://example.com/', '/relative', '', undefined]) {
    assert.equal(isWebUrl(url), false, String(url));
  }
});
