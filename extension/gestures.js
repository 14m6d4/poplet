// OPEN-1: the triggers that are more than a click. This file comes before the other listeners of the extension, so
// that the click that ends a long press is not taken for another trigger.

function openTarget({ url }, { screenX: x, screenY: y }) {
  chrome.runtime.sendMessage({ type: 'open', url, pointer: { x, y } });
}

// How far the pointer can move in a long press, in px. A hand is not quite still.
const PRESS_SLOP = 5;

let press;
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
  const url = targetUrl(pathOf(event));
  if (!url) return;
  press = event;
  pressTimer = setTimeout(() => {
    longPressed = true;
    openTarget({ url }, event);
  }, settings.longPressMs);
}, true);

window.addEventListener('pointermove', (event) => {
  // A second button is a move too.
  if (press && (event.buttons !== 1 || distance(press, event) > PRESS_SLOP)) endPress();
}, true);

for (const type of ['pointerup', 'pointercancel', 'dragstart', 'contextmenu', 'scroll', 'wheel', 'keydown']) {
  window.addEventListener(type, endPress, { capture: true, passive: true });
}

window.addEventListener('click', (event) => {
  // The release can be lost, for example over another window. A click made with the keyboard has detail 0.
  if (!longPressed || !event.isTrusted || !event.detail) return;
  longPressed = false;
  event.preventDefault();
  event.stopImmediatePropagation();
}, true);

window.addEventListener('dragstart', (event) => {
  if (!longPressed) return;
  // The button is still down after a long press.
  event.preventDefault();
  event.stopImmediatePropagation();
}, true);
