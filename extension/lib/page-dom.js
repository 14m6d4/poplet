(() => {
  const { isSearchable, isWebUrl } = typeof require === 'function' ? require('./url.js') : globalThis.Poplet.url;
  const { isOutside } = typeof require === 'function' ? require('./site.js') : globalThis.Poplet.site;

  // The last one is the picker of a select. :is() because Chromium before 133 throws on a bare :open.
  const OPEN = 'dialog[open], :popover-open, select:is(:open)';
  const CLOSES_ON_ESC = 'select, :modal:not([closedby="none" i]), dialog:is([closedby="any" i], [closedby="closerequest" i]), [popover]:not([popover="manual" i])';

  function createPageDom({
    win = window,
    doc = document,
    domApi = globalThis.chrome?.dom,
    loc = location,
    pageOrigin = origin,
  } = {}) {
    // A frame counts as its own site and as that of every page around it. about:blank and srcdoc have no
    // site of their own, and origin gives that of the page that wrote them.
    function originsHere() {
      return [loc.origin, pageOrigin, ...(loc.ancestorOrigins ?? [])];
    }

    // The slot that shows an element. assignedSlot does not tell of one in a closed shadow root.
    function slotOf(element) {
      if (element.assignedSlot || !(element.parentElement instanceof win.HTMLElement)) return element.assignedSlot;
      const slots = domApi?.openOrClosedShadowRoot(element.parentElement)?.querySelectorAll('slot') ?? [];
      return [...slots].find((slot) => slot.assignedElements().includes(element));
    }

    // Adds what is at this point inside the first element of the path, which can also be the document, and the closed
    // shadow roots around that.
    function pathInside(path, event) {
      for (;;) {
        const root = path[0] === doc ? doc : path[0] instanceof win.HTMLElement && domApi?.openOrClosedShadowRoot(path[0]);
        const element = root && root.elementFromPoint(event.clientX, event.clientY);
        if (!element || !root.contains(element)) break;
        path = [element, ...path];
      }
      const around = [];
      for (let element = path[0]; element instanceof win.Element;) {
        around.push(element);
        element = slotOf(element) ?? element.parentElement ?? element.getRootNode().host;
      }
      return [...new Set([...around, ...path])];
    }

    // The elements under the pointer, innermost first. composedPath() stops at a closed shadow root,
    // so look inside those by position.
    function pathOf(event) {
      return pathInside(event.composedPath(), event);
    }

    // This root and every shadow root under it.
    function rootsIn(root) {
      return [root, ...[...root.querySelectorAll('*')].flatMap((element) => {
        const shadow = element instanceof win.HTMLElement && domApi?.openOrClosedShadowRoot(element);
        return shadow ? rootsIn(shadow) : [];
      })];
    }

    function linkIn(path) {
      return path.find((node) => node instanceof win.Element && node.matches(':any-link'));
    }

    function linkUrl(link) {
      // An SVG link's href is an object that holds the attribute as written.
      return typeof link.href === 'string' ? link.href : URL.parse(link.href.baseVal, link.baseURI)?.href;
    }

    // The URL a trigger opens for these elements, or undefined to leave them to the browser.
    function targetUrl(path) {
      const link = linkIn(path);
      const image = path[0] instanceof win.HTMLImageElement ? path[0].currentSrc : undefined;
      const url = link ? linkUrl(link) : image;
      return isWebUrl(url) ? url : undefined;
    }

    // OPEN-7. A plain click means more than following the link when the link is a download or is being edited, or when
    // there is a control in it.
    function isOutsideLink(path, url) {
      const link = linkIn(path);
      if (!link || link.hasAttribute('download') || link.isContentEditable) return false;
      const inside = path.slice(0, path.indexOf(link));
      return !inside.some((node) => node.matches?.('button, input, select, textarea, label, summary, [role="button"]')) && isOutside(url, originsHere());
    }

    // The text selected in this frame, or '' when there is nothing to search.
    function selectedText() {
      const text = win.getSelection().toString();
      return isSearchable(text) ? text : '';
    }

    function isOnSelection(node, { clientX: x, clientY: y }) {
      if (!(node instanceof win.Element)) return false;
      // A text field does not say where its selection is.
      if (node.matches('input, textarea')) return node.matches(':focus');
      return [node.getRootNode(), doc].some((root) => {
        const selection = root.getSelection();
        return selection.rangeCount && [...selection.getRangeAt(0).getClientRects()]
          .some(({ left, right, top, bottom }) => x >= left && x <= right && y >= top && y <= bottom);
      });
    }

    // Whether a frame under this window has the name. This also finds the frames of other origins.
    function hasFrame(parent, name) {
      const frames = Array.from({ length: parent.length }, (_, index) => parent[index]);
      let named;
      try { named = parent[name]; } catch { /* another origin, without a frame of that name */ }
      return frames.includes(named) || frames.some((frame) => hasFrame(frame, name));
    }

    // The browser opens a new tab for "_blank" and for any name it does not find.
    function asksForNewTab(link) {
      const target = link.getAttribute('target') || doc.querySelector('base[target]')?.target;
      if (!target) return false;
      const keyword = target.toLowerCase();
      // "_blank" never names a frame, so there is nothing to look for.
      if (keyword === '_blank') return true;
      if (['_self', '_parent', '_top'].includes(keyword) || hasFrame(win.top, target)) return false;
      // A window does not list its frames in shadow DOM.
      return !rootsIn(doc).some((root) => root.querySelector(`iframe[name="${win.CSS.escape(target)}"]`));
    }

    // The open dialogs, popovers and pickers of the page, shadow DOM included.
    function openElements() {
      return rootsIn(doc).flatMap((root) => [...root.querySelectorAll(OPEN)]);
    }

    return {
      asksForNewTab,
      isOnSelection,
      isOutsideLink,
      linkIn,
      linkUrl,
      openElements,
      originsHere,
      pathInside,
      pathOf,
      rootsIn,
      selectedText,
      targetUrl,
    };
  }

  const api = { CLOSES_ON_ESC, OPEN, createPageDom };
  (globalThis.Poplet ??= {}).pageDom = api;
  if (typeof module === 'object') module.exports = api;
})();
