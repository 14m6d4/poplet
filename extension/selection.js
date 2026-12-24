// The text selected in this frame, or '' when there is nothing to search. The browser gives what is
// selected in a password field as bullets only, also once the field has lost the focus.
function selectedText() {
  const text = getSelection().toString();
  return /^[•\s]*$/.test(text) ? '' : text;
}
