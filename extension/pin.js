const PIN = '📌';

// The title the page gave itself, while the popup is pinned and the title is marked.
let ownTitle;

const markedTitle = () => `${PIN} ${ownTitle}`.trim();

function markTitle() {
  if (document.title === markedTitle()) return;
  ownTitle = document.title;
  document.title = markedTitle();
}

const titleObserver = new MutationObserver(markTitle);

function showPin(pinned) {
  if (pinned === (ownTitle !== undefined)) return;
  if (pinned) {
    markTitle();
    titleObserver.observe(document, { childList: true, characterData: true, subtree: true });
  } else {
    titleObserver.disconnect();
    document.title = ownTitle;
    ownTitle = undefined;
  }
}

// ACT-2: the window shows the title of the top frame.
if (window === top) {
  chrome.runtime.onMessage.addListener((message) => {
    if (message.type === 'inPopup') showPin(Boolean(message.pinned));
  });
}
