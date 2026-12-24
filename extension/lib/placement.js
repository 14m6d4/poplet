// Rectangles are { left, top, width, height } in screen coordinates, as chrome.windows and
// chrome.system.display report them.

function displayOf(displays, rect) {
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  return displays.find(({ bounds }) => x >= bounds.left && x < bounds.left + bounds.width
    && y >= bounds.top && y < bounds.top + bounds.height) ?? displays[0];
}

function centreIn(workArea, size) {
  const width = Math.min(size.width, workArea.width);
  const height = Math.min(size.height, workArea.height);
  return {
    left: Math.round(workArea.left + (workArea.width - width) / 2),
    top: Math.round(workArea.top + (workArea.height - height) / 2),
    width,
    height,
  };
}

if (typeof module === 'object') module.exports = { displayOf, centreIn };
