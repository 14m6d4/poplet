function isWebUrl(url) {
  return ['http:', 'https:'].includes(URL.parse(url)?.protocol);
}

function hostnameOf(url) {
  return URL.parse(url)?.hostname;
}

// False for nothing but spaces, and for a selection in a password field, which the browser gives as
// bullets, also once the field has lost the focus.
function isSearchable(text = '') {
  return !/^[•\s]*$/.test(text);
}

// The address that searches an engine for this text. Split, because String.replace would expand $& and
// $' in the text.
function engineUrl(template, text) {
  return template.split('%s').join(encodeURIComponent(text.trim().toWellFormed()));
}

// The name as a menu title that shows it: the browser takes a single & as the mark of an access key, and puts the
// selected text where %s is. It has no escape for %s, so an invisible word joiner goes in between.
function menuTitle(name) {
  return name.replaceAll('&', '&&').replaceAll('%s', '%\u{2060}s');
}

// Why an engine cannot be saved, or undefined when it can.
function engineError({ name, url }) {
  if (typeof name !== 'string' || !name.trim()) return 'it needs a name';
  if (typeof url !== 'string' || !url.includes('%s')) return 'its URL needs %s where the text goes';
  if (isWebUrl(url)) return undefined;
  return /^https?:\/\//i.test(url)
    ? 'its URL needs a valid address, such as https://example.com/, before %s'
    : 'its URL must start with http:// or https://';
}

if (typeof module === 'object') module.exports = { engineError, engineUrl, hostnameOf, isSearchable, isWebUrl, menuTitle };
