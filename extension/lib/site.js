(() => {
  const { hostnameOf, isWebUrl } = typeof require === 'function' ? require('./url.js') : globalThis.Poplet.url;

  // The hostname in what the user typed or pasted, or undefined when there is none.
  function siteOf(text) {
    if (typeof text !== 'string') return undefined;
    const typed = text.trim().replace(/^\*\./, ''); // the subdomains are covered anyway
    const url = typed.includes('://') ? typed : `http://${typed}`;
    const site = isWebUrl(url) ? hostnameOf(url).replace(/\.$/, '') : '';
    return /^([\w-]+(\.[\w-]+)*|\[[\da-f:.]+\])$/.test(site) ? site : undefined;
  }

  // SITE-1: whether one of these origins is on a blocked site or on a subdomain of one.
  function isBlockedSite(sites, origins) {
    return origins.some((origin) => {
      const host = hostnameOf(origin)?.replace(/\.$/, '');
      return host && sites.some((site) => host === site || host.endsWith(`.${site}`));
    });
  }

  // OPEN-7: whether this address is on another hostname than each of these origins, "www." aside.
  function isOutside(url, origins) {
    const nameOf = (address) => hostnameOf(address)?.replace(/^www\.|\.$/g, '');
    return origins.every((origin) => nameOf(origin) !== nameOf(url));
  }

  const api = { isBlockedSite, isOutside, siteOf };
  (globalThis.Poplet ??= {}).site = api;
  if (typeof module === 'object') module.exports = api;
})();
