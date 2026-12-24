# Poplet handles its own hotkeys instead of `chrome.commands`

`chrome.commands` is the standard way to add shortcuts, but users can only change them on a browser page most never find, and an extension can suggest at most four. Poplet listens for keys in its content script and stores the combinations in its own settings, so everything is edited on one options page.

## Consequences

- Hotkeys do not work where content scripts cannot run (browser pages, extension stores) or while the address bar has focus. The context menu and toolbar icon cover those cases, and the options page says so.
- Combinations the browser reserves for itself never reach the page and cannot be used.
- A page could listen for the same combination. Poplet listens in the capture phase from document start, so its own hotkeys win.
