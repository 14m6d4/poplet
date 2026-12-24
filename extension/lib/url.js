function isWebUrl(url) {
  return ['http:', 'https:'].includes(URL.parse(url)?.protocol);
}

if (typeof module === 'object') module.exports = { isWebUrl };
