// The text selected in this frame, or '' when there is nothing to search. The browser gives what is
// selected in a password field as bullets only, also once the field has lost the focus.
function selectedText() {
  const text = getSelection().toString();
  return /^[•\s]*$/.test(text) ? '' : text;
}

// The toolbar icon asks every frame of the tab at once, and the first answer counts. Frames keep their
// selections, so the one the user is in answers before any other.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const text = message.type === 'selection?' && selectedText();
  if (!text) return undefined;
  if (document.hasFocus() && !document.activeElement?.matches('iframe, frame')) return sendResponse(text);
  setTimeout(sendResponse, 100, text);
  return true;
});
