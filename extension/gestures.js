// OPEN-1: the triggers that are more than a click. This file comes before the other listeners of the extension, so
// that the click that ends a long press is not taken for another trigger.

// Opens a popup for a URL, or searches the text.
function openTarget({ url, text }, { screenX: x, screenY: y }) {
  chrome.runtime.sendMessage({ type: url ? 'open' : 'search', url, text, pointer: { x, y } });
}

// How far the pointer can move in a long press, in px. A hand is not quite still.
const PRESS_SLOP = 5;

let press;
let pressPath;
let pressTimer;
// True from the moment a long press opens its popup until the click that ends it, or the next press.
let longPressed = false;

function endPress() {
  clearTimeout(pressTimer);
}

function distance(from, to) {
  return Math.hypot(to.screenX - from.screenX, to.screenY - from.screenY);
}

window.addEventListener('pointerdown', (event) => {
  endPress();
  longPressed = false;
  if (event.button !== 0 || event.pointerType !== 'mouse' || !hasNoModifier(event) || !mayTrigger('longPress', event)) return;
  const path = pathOf(event);
  const url = targetUrl(path);
  if (!url) return;
  press = event;
  pressPath = path;
  pressTimer = setTimeout(() => {
    longPressed = true;
    openTarget({ url }, event);
  }, settings.longPressMs);
}, true);

window.addEventListener('pointermove', (event) => {
  // A second button is a move too.
  if (press && (event.buttons !== 1 || distance(press, event) > PRESS_SLOP)) endPress();
}, true);

for (const type of ['pointerup', 'pointercancel', 'dragstart', 'contextmenu', 'wheel', 'keydown']) {
  window.addEventListener(type, endPress, { capture: true, passive: true });
}
// Other parts of a page can scroll by themselves, such as a live chat.
window.addEventListener('scroll', (event) => { if (pressPath?.includes(event.target)) endPress(); }, { capture: true, passive: true });

window.addEventListener('click', (event) => {
  // The release can be lost, for example over another window. A click made with the keyboard has detail 0.
  if (!longPressed || !event.isTrusted || !event.detail) return;
  longPressed = false;
  event.preventDefault();
  event.stopImmediatePropagation();
}, true);

// Esc ends a drag in the same way as a drop on nothing: with dragend and the dropEffect 'none'. So Poplet takes the
// drops that nothing on the page takes, because only a real drop gives a drop event.
// The browser shows a drag to no frame of another origin than the one it began in.

// What is being dragged from a frame of this tab, and where on the screen the drag began.
let dragged;
// Whether the page leaves a drop at the last place of the drag to Poplet.
let takesDrop = false;
// Ends the listeners of the last dragenter or dragover.
let dragoverEnd = new AbortController();

// Also tells the other frames of the tab, because the drag can end in one of those.
function setDragged(target) {
  dragged = target;
  chrome.runtime.sendMessage({ type: 'dragged', target });
}

chrome.runtime.onMessage.addListener((message) => {
  if (message.type === 'dragged') dragged = message.target;
});

// The browser drags HTML links by itself, but not SVG ones.
window.addEventListener('pointerdown', (event) => {
  if (!mayTrigger('drag', event)) return;
  const path = pathOf(event);
  const link = linkIn(path);
  if (!(link instanceof SVGElement) || !targetUrl(path)) return;
  const style = link.getAttribute('style');
  link.style.webkitUserDrag = 'element';
  link.style.userSelect = 'none';
  const restore = () => {
    link.setAttribute('style', style ?? '');
    // Without the line above this would leave an empty one.
    if (style === null) link.removeAttribute('style');
  };
  // The browser cancels the pointer as soon as the drag has begun.
  const released = new AbortController();
  for (const type of ['pointerup', 'pointercancel']) {
    window.addEventListener(type, () => { released.abort(); restore(); }, { capture: true, signal: released.signal });
  }
}, true);

window.addEventListener('dragstart', (event) => {
  if (longPressed) {
    // The button is still down after a long press.
    event.preventDefault();
    event.stopImmediatePropagation();
    return;
  }
  if (!mayTrigger('drag', event)) return;
  const { types } = event.dataTransfer;
  // The browser gives a selection as text without an address, also when it is dragged by a link in it.
  const isSelection = types.includes('text/plain') && !types.includes('text/uri-list');
  const target = isSelection ? { text: selectedText() } : { url: targetUrl(pathOf(event)) };
  if (!target.url && !target.text) return;
  // An SVG link comes without data.
  if (target.url && !types.length) event.dataTransfer.setData('text/uri-list', target.url);
  setDragged({ ...target, screenX: event.screenX, screenY: event.screenY });
}, true);

// The browser gives up a drop when the last event before it was not accepted, and on each element it comes to it sends
// a dragenter first. So take the drop from the first event on, or a quick drag is lost.
// shortcut: a quick drop on a target that accepts only in dragover opens a popup, because nothing tells of that target yet.
for (const type of ['dragenter', 'dragover']) {
  window.addEventListener(type, (event) => {
    takesDrop = false;
    dragoverEnd.abort();
    if (!dragged) return;
    dragoverEnd = new AbortController();
    // On every element, because the page can stop the event at any of them without accepting the drop. Added again each
    // time, to come after the listeners the page has there.
    // shortcut: misses stopImmediatePropagation and a stop on window on the way down, which need a guess from the
    // event before. Upgrade when a site does that without accepting the drop.
    for (const node of pathOf(event)) {
      for (const capture of [true, false]) node.addEventListener(type, takeDrop, { capture, signal: dragoverEnd.signal });
    }
  }, true);
}

function takeDrop(event) {
  // Only the last listener that the event reaches knows whether the page accepted the drop. cancelBubble is true once
  // the event was stopped.
  const isLast = event.cancelBubble || (event.currentTarget === window && event.eventPhase === Event.BUBBLING_PHASE);
  if (!isLast) return;
  if (!dragged || !mayTrigger('drag', event)) return;
  if (event.defaultPrevented && event.dataTransfer.dropEffect !== 'none') return;
  // The browser itself drops into text fields.
  if (pathOf(event)[0].matches?.(':read-write')) return;
  event.preventDefault();
  // Where the site allows neither, as for a list that is sorted by dragging, there is no drop.
  event.dataTransfer.dropEffect = event.dataTransfer.effectAllowed.startsWith('link') ? 'link' : 'copy';
  takesDrop = true;
}

window.addEventListener('drop', (event) => {
  if (!takesDrop || !dragged || !event.isTrusted) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (distance(dragged, event) >= settings.dragDistance) openTarget(dragged, event);
}, true);

window.addEventListener('dragend', () => { if (dragged) setDragged(undefined); }, true);
// There is no dragend when the page takes the dragged element away, and no pointermove during a drag.
window.addEventListener('pointermove', () => { dragged = undefined; }, true);

// The keys go to the frame that has the focus, and the mouse to the frame that has the pointer. So the first tells
// all frames of the tab about a double-tap, and the second knows what is under the pointer and whether a click or the
// wheel came in between.

const MODIFIER_KEYS = { shift: 'Shift', ctrl: 'Control', alt: 'Alt' };

// From the first press to the last release, in ms.
const DOUBLE_TAP_TIME = 600;

// The last pointer event, while the pointer is in this frame.
let hover;
// When the mouse was last used for anything but moving.
let mouseUsedAt = 0;
// When the modifier was pressed: the tap that is going on, and the one before it.
let pressedAt;
let lastTapAt;

// Frames have their own clocks, which start when they load.
const timeOf = (event) => performance.timeOrigin + event.timeStamp;

for (const type of ['pointermove', 'pointerover']) {
  window.addEventListener(type, (event) => { hover = event; }, true);
}
window.addEventListener('pointerout', (event) => { if (!event.relatedTarget) hover = undefined; }, true);
for (const type of ['pointerdown', 'wheel']) {
  window.addEventListener(type, (event) => { mouseUsedAt = timeOf(event); }, { capture: true, passive: true });
}

window.addEventListener('keydown', (event) => {
  if (event.repeat) return;
  const isTap = mayTrigger('doubleTap', event) && !event.isComposing
    && event.key === MODIFIER_KEYS[settings.modifier] && isModifierHeld(event);
  pressedAt = isTap ? timeOf(event) : undefined;
  if (!isTap) lastTapAt = undefined;
}, true);

window.addEventListener('keyup', (event) => {
  const isTap = pressedAt && event.key === MODIFIER_KEYS[settings.modifier] && hasNoModifier(event);
  if (isTap) {
    // Windows would move the focus to the menu of the browser, and the second tap with it.
    if (event.key === 'Alt') event.preventDefault();
    if (timeOf(event) - lastTapAt <= DOUBLE_TAP_TIME) {
      chrome.runtime.sendMessage({ type: 'doubleTap', since: lastTapAt });
      pressedAt = undefined;
    }
  }
  lastTapAt = isTap ? pressedAt : undefined;
  pressedAt = undefined;
}, true);

chrome.runtime.onMessage.addListener((message) => {
  if (message.type !== 'doubleTap' || !hover || mouseUsedAt > message.since || !mayTrigger('doubleTap', hover)) return;
  // By position, because the page can have scrolled since the pointer moved.
  const path = pathInside([document], hover);
  // The pointer is in that iframe, which knows better what is under it.
  if (path[0].contentWindow) return;
  const url = targetUrl(path);
  const text = !url && isOnSelection(path[0], hover) && selectedText();
  if (url || text) openTarget({ url, text }, hover);
});

function isOnSelection(node, { clientX: x, clientY: y }) {
  if (!(node instanceof Element)) return false;
  // A text field does not say where its selection is.
  if (node.matches('input, textarea')) return node.matches(':focus');
  return [node.getRootNode(), document].some((root) => {
    const selection = root.getSelection();
    return selection.rangeCount && [...selection.getRangeAt(0).getClientRects()]
      .some(({ left, right, top, bottom }) => x >= left && x <= right && y >= top && y <= bottom);
  });
}
