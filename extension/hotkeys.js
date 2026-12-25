// The hotkey is ours, so the page sees neither the press nor the release of its key.
for (const type of ['keydown', 'keyup']) {
  window.addEventListener(type, (event) => {
    if (!settings || !event.isTrusted || event.isComposing || !chrome.runtime?.id) return;
    const action = actionOf(settings, hotkeyOf(event));
    if (!action) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (type === 'keydown' && !event.repeat) chrome.runtime.sendMessage({ type: action, text: action === 'hotkeySearch' ? selectedText() : undefined });
  }, true);
}
