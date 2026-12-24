# Poplet

Open links, images, searches and pages in a popup window, without leaving the page you are reading. For Microsoft Edge and other Chromium browsers.

**Status: in development, not released.** Shift+click on a link or an image opens it in a popup next to the pointer, at the size you last gave a popup of that site, and dims the page behind it. The popup closes when you go back to a normal window or press Esc, and links in it stay in it. Alt+P or the context menu turns a page into a popup and back into a tab, and maximizing a popup makes it a tab too. The context menu also opens a link or an image, and searches the selected text with any engine of your list; Alt+S searches it with the first one. Alt+K or the context menu pins a popup so that it stays open, and Alt+Z reopens the last closed one. Dragging a link, an image or selected text onto nothing, tapping Shift twice over it, and a long press on a link or an image open popups too, once you turn them on. The toolbar icon opens the options, or can be set to turn the page into a popup or to search the selected text. The options page holds the list of engines and the sites where the mouse triggers and the double-tap are off, and changes or turns off each of these except where links in a popup open. Still to come: the final layout of the options page. The full specification is in [`docs/PRD.md`](./docs/PRD.md).

- Shift+click a link, or use the context menu, to open it in a popup next to the pointer
- Go back to your page and the popup closes itself, unless you pin it
- Turn any tab into a popup and back without losing what you typed
- Change every trigger and hotkey on one options page
- No tracking, no accounts, no network requests of its own

Inspired by [Open in Popup Window](https://github.com/emvaized/open-in-popup-window-extension) by emvaized.

## Install from source

There is no build step: the `extension/` folder is the extension.

1. Open `edge://extensions` (or `chrome://extensions`) and turn on **Developer mode**.
2. Choose **Load unpacked** and select the `extension/` folder.
3. Reload the tabs that were already open: Poplet starts working in a page when the page loads.

The options are under **Details** → **Extension options**. To use Poplet in InPrivate or Incognito windows, allow it on the same page.

## Tests

With Node 24.5 or later:

```sh
npm ci
npx playwright install chromium

npm run test:unit   # pure functions
npm run test:e2e    # the real extension in Chromium
npm test            # both
```

The end-to-end tests run headless. Headless Chromium does not report window focus, so there the tests send that event themselves; `HEADED=1 npm run test:e2e -- --workers=1` runs them in visible windows with real focus.

## License

[MIT](./LICENSE)
