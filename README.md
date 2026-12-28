# Poplet

Open links, images, searches and pages in a popup window, without leaving the page you are reading. For Microsoft Edge and other Chromium browsers.

**Status: all of versions 1 and 2 is there, not released yet.** The full specification is in [`docs/PRD.md`](./docs/PRD.md).

**Open**

- Shift+click a link or an image, or drag it a little and drop it, to open it in a popup. The page behind it dims.
- The context menu does the same, and searches the selected text with any engine of your list, such as Google or Google Translate.
- Once you turn it on, the context menu opens links in an incognito popup as well.
- Alt+S searches the selected text with the first engine.
- Alt+P, or the context menu, turns the whole page into a popup, and back into a tab without losing what you typed. Maximizing a popup makes it a tab too.
- Dragging selected text searches it. Tapping Shift twice, a long press, and a click on a link to another site in a pinned tab open popups as well, once you turn them on.

**Close**

- Go back to a normal window and the popup closes itself, unless you pin it with Alt+K, minimize it, or it is playing audio. A page you turned into a popup stays open.
- Esc closes the popup you are in, and Alt+Z reopens the last closed one.

**Good to know**

- Links in a popup stay in it. A popup that you resize keeps that size for its site, and its context menu has a mobile, a half screen and the default size.
- One options page, opened with the toolbar icon, changes or turns off the triggers, hotkeys, closing rules, position, size and dimming, and exports and imports all of that as a file. It also has the sites where the mouse triggers and the double-tap do nothing.
- Hotkeys and mouse triggers do not work on browser pages and in extension stores. The toolbar icon can be set to turn those pages into popups.
- It can remove tracking parameters, such as `utm_source`, from the links it opens, once you turn that on.
- No tracking, no accounts, no network requests of its own.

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
