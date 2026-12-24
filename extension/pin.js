const PIN = '📌';

let pinned = false;
// The title the page gave itself.
let ownTitle = '';
// The browser's PDF viewer titles the window itself and leaves document.title empty, so the service worker says
// what that title is.
const isPdf = document.contentType === 'application/pdf';
let pdfTitle = '';
// Holds the mark while the page has no title of its own.
const standIn = document.createElement('title');
let markedAt = -Infinity;
let markTimer;

// document.title has no spaces at its ends.
const withMark = (title) => (title.startsWith(PIN) ? title : `${PIN} ${title}`.trim());

function readOwnTitle() {
  const title = isPdf ? pdfTitle : document.title;
  if (title === ownTitle || title === withMark(ownTitle)) return;
  // The page can build on a title it read with our mark in it, or put that back later.
  // shortcut: a pin the page itself puts in a new title is lost on unpin, keep the marked titles if that matters.
  ownTitle = title.replaceAll(/📌 ?/gu, '').trim();
}

function markTitle() {
  readOwnTitle();
  if (document.title === withMark(ownTitle)) return;
  // The title of the page can still come.
  if (!ownTitle && document.readyState === 'loading') return;
  // At the end, because the first title of a document counts and the page can still add one.
  if (document.head && !document.querySelector('title:not(svg *)')) document.documentElement.append(standIn);
  document.title = withMark(ownTitle);
  markedAt = performance.now();
}

// Marks a new title at once, except when the last mark is that recent: a page that puts its own title back
// after every change would otherwise never get any further.
const titleObserver = new MutationObserver(() => {
  clearTimeout(markTimer);
  if (performance.now() - markedAt > 100) markTitle();
  else markTimer = setTimeout(markTitle, 100);
});

function showPin(isPinned) {
  if (isPinned === pinned) return;
  pinned = isPinned;
  if (pinned) {
    ownTitle = isPdf ? pdfTitle : document.title;
    markTitle();
    document.addEventListener('DOMContentLoaded', markTitle);
    titleObserver.observe(document, { childList: true, characterData: true, subtree: true });
  } else {
    titleObserver.disconnect();
    document.removeEventListener('DOMContentLoaded', markTitle);
    clearTimeout(markTimer);
    readOwnTitle();
    if (document.title !== ownTitle) document.title = ownTitle;
    if (!ownTitle || document.querySelector('title:not(svg *)') !== standIn) standIn.remove();
  }
}

function readPdfTitle(title) {
  // Our own mark is reported too.
  if (!isPdf || title.startsWith(PIN)) return;
  pdfTitle = title;
  if (!pinned) return;
  // The viewer replaced the mark in the window but not in the document, where setting the same title again does nothing.
  // Not textContent: that empties the title first, the window shows the address for it, and we would answer that forever.
  standIn.text = PIN;
  markTitle();
}

// ACT-2: the window shows the title of the top frame.
if (window === top) {
  chrome.runtime.onMessage.addListener((message) => {
    if (message.title) readPdfTitle(message.title);
    if (message.type === 'inPopup') showPin(Boolean(message.pinned));
  });
}
