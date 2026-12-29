(() => {
  // Rectangles are { left, top, width, height } in screen coordinates, as chrome.windows and
  // chrome.system.display report them.

  function displayOf(displays, rect) {
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    return displays.find(({ bounds }) => x >= bounds.left && x < bounds.left + bounds.width
      && y >= bounds.top && y < bounds.top + bounds.height) ?? displays[0];
  }

  // Where a popup of this size goes: near { x, y } when the position is 'pointer' and there is one,
  // else in the centre or at the edge or corner that the position names.
  function place(workArea, size, position, pointer) {
    const width = Math.min(size.width, workArea.width);
    const height = Math.min(size.height, workArea.height);
    const maxLeft = workArea.left + workArea.width - width;
    const maxTop = workArea.top + workArea.height - height;
    const at = (left, top) => ({ left: Math.round(left), top: Math.round(top), width, height });

    if (position === 'pointer' && pointer) {
      const { x, y } = pointer;
      const gap = 10;
      const clampLeft = (left) => Math.min(Math.max(left, workArea.left), maxLeft);
      const clampTop = (top) => Math.min(Math.max(top, workArea.top), maxTop);
      const after = clampLeft(x + gap);
      const before = clampLeft(x - gap - width);
      const below = clampTop(y + gap);
      const above = clampTop(y - gap - height);
      if (after > x) return at(after, clampTop(y));
      if (before + width <= x) return at(before, clampTop(y));
      if (below > y) return at(clampLeft(x), below);
      return at(clampLeft(x), above);
    }

    const along = (start, end, low, high) => (
      position.includes(start) ? low : position.includes(end) ? high : (low + high) / 2);
    return at(along('left', 'right', workArea.left, maxLeft), along('top', 'bottom', workArea.top, maxTop));
  }

  // This rectangle moved inside the work area, and shrunk if it is larger.
  function moveInside(workArea, rect) {
    const width = Math.min(rect.width, workArea.width);
    const height = Math.min(rect.height, workArea.height);
    return {
      left: Math.min(Math.max(rect.left, workArea.left), workArea.left + workArea.width - width),
      top: Math.min(Math.max(rect.top, workArea.top), workArea.top + workArea.height - height),
      width,
      height,
    };
  }

  // The half of the work area that the centre of this rectangle is in, the right one when it is in the middle.
  function halfOf(workArea, { left, width }) {
    const half = Math.floor(workArea.width / 2);
    const isLeft = left + width / 2 < workArea.left + workArea.width / 2;
    return { left: isLeft ? workArea.left : workArea.left + workArea.width - half, top: workArea.top, width: half, height: workArea.height };
  }

  // True when a popup of the size before was given another size by hand. One px is not enough: with a scaled display
  // the browser can report a size it was given that far off. A new height that fills the work area is a snap; a popup
  // that already had that height can still get another width.
  function isResize(before, { width, height, state }, workArea) {
    return state === 'normal' && (Math.abs(width - before.width) > 1 || Math.abs(height - before.height) > 1)
      && (height < workArea.height || height === before.height);
  }

  const api = { displayOf, halfOf, isResize, moveInside, place };
  (globalThis.Poplet ??= {}).placement = api;
  if (typeof module === 'object') module.exports = api;
})();
