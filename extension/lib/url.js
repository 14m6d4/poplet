function isWebUrl(url) {
  return ['http:', 'https:'].includes(URL.parse(url)?.protocol);
}

function hostnameOf(url) {
  return URL.parse(url)?.hostname;
}

if (typeof module === 'object') module.exports = { hostnameOf, isWebUrl };
