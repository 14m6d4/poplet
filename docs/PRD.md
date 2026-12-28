# Poplet: product requirements

Status: approved for implementation, 2026-12-24. Version 2 added on 2026-12-28.

This file is the source of truth for what Poplet does. Terms are defined in [`GLOSSARY.md`](../GLOSSARY.md). Decisions with a non-obvious reason are in [`docs/adr/`](./adr/). If the code and this file disagree, fix one of them in the same change.

## Problem

Reading a link means leaving the page you are on, or piling up tabs. Existing popup extensions solve this, but the one this project is modelled on ([open-in-popup-window-extension](https://github.com/emvaized/open-in-popup-window-extension)) depends on one maintainer's schedule, has recurring bugs, and lacks features we want.

## Solution

Poplet opens a link, an image, a text search or the current page in a real browser popup window, placed in the centre of the display or next to the pointer, and closes it when you go back to what you were reading. Every trigger, hotkey and closing rule can be changed on the options page.

Target: Microsoft Edge first, any Chromium browser with Manifest V3 second.

## Requirements

Each requirement has an ID. Tickets, tests and commits refer to it.

### Opening

**OPEN-1 Triggers.** A trigger opens a popup from the page. Each one can be switched on or off on its own.

| Trigger | Default | Acts on |
|---|---|---|
| Modifier+click (Shift; can be Ctrl or Alt) | on | link, image |
| Context menu | on | link, image, selected text, page |
| Drag and drop (50 px, adjustable) | on | link, image, selected text |
| Double-tap the modifier while hovering | off | link, image, selected text |
| Long press, left button (600 ms, adjustable) | off | link, image |
| Click in a pinned tab | off | link to another site |
| Toolbar icon | opens options | page, or a search for the selected text, when set to |

- An off trigger changes nothing on the page: the browser's and the site's own behaviour is intact.
- A trigger that fires suppresses the browser's default action and the site's own click handler. One gesture never both opens a popup and navigates.
- Triggers work in iframes, in shadow DOM and on SVG links.
- A drag has to end at least 50 px from where it began. This distance can be set from 10 to 500 px. Pressing Esc, or dropping on a target that accepts the drop, opens nothing.
- A drag that starts in a cross-origin iframe has to end in that iframe. A drag that the site allows only as a move opens nothing.
- Both taps of a double-tap have to fit in 600 ms. A link or image under the pointer goes before selected text. Another key, a click or the wheel between the taps cancels it.
- The time of a long press can be set from 200 to 5000 ms. Releasing the button, moving more than 5 px, a key, another button, the wheel or a scroll ends the press.
- When a click on the toolbar icon or in the context menu cannot open anything, the toolbar icon shows "!" and the reason on that tab.
- A popup that gets no page, for example because its link is a download, says so. It is not in the list of reopen.

**OPEN-2 What opens.**

- Only `http:` and `https:` targets open. Anything else (`mailto:`, `javascript:`, `data:`, `blob:`) is left to the browser.
- An image inside a link opens the link. A bare image opens its own URL in the browser's image viewer.
- In the context menu, an image inside a link that is not `http:` or `https:` opens nothing.
- Selected text opens a search with the first engine in the list (ENG-1), except from the context menu, where the user picks the engine.
- Every link opens a new popup. Popups are never reused.
- A popup opened from an incognito window is incognito.

**OPEN-3 Current page.** The toggle hotkey, the context menu or the toolbar icon turns the current tab into a page popup.

- Default: the tab itself moves, so form input, scroll position and playing media survive. See [ADR 0003](./adr/0003-move-the-live-tab.md).
- Option: duplicate instead, leaving the original tab in place.

**OPEN-4 Links inside a popup.**

- A plain click on a link navigates inside the same popup, including links that ask for a new tab (`target="_blank"`, or a name that no frame of the page has). In a sandboxed iframe that may not navigate the top page, such a link does what the sandbox allows: with `allow-popups` it opens a link popup, without it nothing.
- A trigger used inside a popup opens another popup. The first one stays open.
- A foreground tab that the page opens by script (`window.open`) becomes another link popup instead of a tab in the normal window, which goes back to the tab it showed. Focus changes this causes do not trigger auto-close.
- Middle click, Ctrl+click and the browser's own "Open link in new tab" still open a tab in the normal window, unless that click is the configured trigger.
- After such a background tab, or a tab that closes at once, the focus goes back to the popup, also when it is pinned or auto-close is off. When the browser had to open a new normal window for the tab, that window keeps the focus.

**OPEN-5 Tracking parameters.** Option, default off: a link or an image that a trigger opens loses the parameters that only track, such as `utm_source`, `fbclid` and `gclid`. The rest of its address stays exactly as written. The list is fixed. Searches, links followed inside a popup and reopened popups are left alone.

**OPEN-6 Incognito popup.** Option, default off: the context menu of a link also offers "Open in incognito popup". It is an option because a second item puts the items of Poplet in a submenu. An incognito window does not offer it.

- The browser has to allow Poplet in incognito first. Until then the item opens nothing, and the toolbar icon says what to do: the browser would open a window that Poplet cannot close or pin.
- Such a popup is a link popup like any other. It dims its source page and closes by auto-close.

**OPEN-7 Pinned tabs.** Option, default off: in a tab that is pinned in the browser, a plain click on an outside link opens a popup, so that the pinned page stays where it is.

- A link is outside when its hostname differs from that of the page, not counting a leading `www.`. In an iframe it has to differ from the hostname of the iframe and of every page around it.
- Enter on the link counts as a click.
- A bare image, a `download` link, a link that is being edited and a button or other control inside a link are left to the page.
- A page that has only just loaded can miss the first click, because it first has to be told that its tab is pinned.

**ENG-1 Engines.** An editable, ordered list of engines, each a name and a URL containing `%s`.

- Defaults: Google (`https://www.google.com/search?q=%s`), Google Translate (`https://translate.google.com/?sl=auto&text=%s&op=translate`).
- The text is trimmed and percent-encoded. `C# & C++ 100% $&` arrives at the engine unchanged.
- Every `%s` in the URL gets the text.
- An engine without a name, without `%s`, or with a non-HTTP(S) URL cannot be saved, and the options page says why.
- With one engine the context menu shows one item; with several it shows a submenu.
- Where other Poplet items apply as well, the browser groups them all in one submenu.
- The list can be empty; then selected text cannot be searched. A list too long to sync is not saved, and the options page says so.

### Placement and size

**POS-1 Position.** Centre (default), near the pointer, or one of the edges and corners. Near the pointer means centre when there is no pointer position: for a hotkey, the toolbar icon and a menu opened with the keyboard.

- The popup opens on the display the pointer is on, or the source window's display if there is no pointer position. Displays left of or above the primary have negative coordinates.
- The popup is always fully inside that display's work area, shrunk if it is larger.
- "Near the pointer" does not cover the pointer when there is room beside it.

**POS-2 Remembered size.** Default size 1200 × 900, editable.

- `Per site` (default): resizing a popup saves the size for the hostname it is showing. A hostname with no saved size uses the default size.
- `One size`: resizing any popup replaces the default size.
- `Off`: resizing saves nothing.
- Maximizing, minimizing, snapping to the full height of the work area or a size preset (ACT-5) is not a resize. A popup that already had the full height can still get a new width.
- Per-site sizes stay on the device, are never saved from incognito, and can be cleared with one button.

### Closing

**CLOSE-1 Auto-close.** When a normal browser window gets focus, Poplet closes every link popup except those that are:

- pinned,
- minimized,
- playing audio (option, default on).

Auto-close as a whole is an option, default on. Focus events caused by opening a popup never close that popup.

**CLOSE-2 Esc.** Esc closes the focused popup, link or page, pinned or not (option, default on). It does nothing when the page handled the key itself, while an input method is composing, or when leaving fullscreen. A key the page prevents or stops, or that closes a dialog or popover, counts as handled.

**CLOSE-3 Page popups** are never closed by auto-close, because they hold the user's real tab. Esc does close them; reopen brings the URL back, but not what was typed.

**CLOSE-4 Foreign popups.** Poplet never closes, moves, resizes, pins or remembers a popup it did not open, such as a sign-in window.

### Popup actions

**ACT-1 Promote.** Turns a popup into a normal tab, keeping page state. Available by the toggle hotkey, the popup's context menu, and maximizing the popup (option, default on). The tab goes to the source window if it is still open, otherwise the last focused normal window, otherwise a new window, and becomes active. An incognito tab only goes to incognito windows. A pinned tab that was turned into a page popup is pinned again.

**ACT-2 Pin.** Toggles by hotkey or the popup's context menu. A pinned popup shows 📌 at the start of its window title, and keeps it when the page changes its title or navigates. A page without a title shows only 📌. Unpinning or promoting gives the page its own title back.

**ACT-3 Reopen.** Opens the most recently closed popup again, as the same kind (link or page popup), with its last URL, position, size and pin. Repeating it walks back through the last 10. The list includes popups closed in any way, excludes promoted and incognito ones and those whose URL Poplet cannot see, and is gone when the browser closes.

- The page where the hotkey is pressed becomes the source page. Reopened from an incognito window, the popup is incognito.
- A popup that was maximized or minimized comes back with the position and size it had before that. Every reopened popup is inside the work area of a connected display.

**ACT-4 Dim.** The source page darkens from the click that opens its popup until the popup closes or the source window gets focus (option, default on, 20%). The dimming never blocks clicks. If the source page has moved to another window, the focus of that window ends it too.

**ACT-5 Size presets.** The popup's context menu gives a popup one of three sizes, inside the work area of its display.

- Mobile size: 390 × 844. With `Per site` it is saved for the hostname the popup is showing.
- Half screen: the half of the work area that the centre of the popup is in, or the right half when it is in the middle. It is never saved.
- Default size: the default size of POS-2. With `Per site` the hostname loses its saved size.
- Mobile and default keep the top left corner of the popup where there is room.
- With `One size` and `Off` a preset saves nothing. In incognito it never does.

### Hotkeys

**KEY-1** Poplet handles its own hotkeys and they are edited on its options page, not in the browser's shortcut settings. See [ADR 0002](./adr/0002-own-hotkeys.md).

| Action | Default |
|---|---|
| Toggle: page → popup, popup → tab | Alt+P |
| Search selected text with the first engine | Alt+S |
| Pin or unpin popup | Alt+K |
| Reopen last closed popup | Alt+Z |

- The options page records a hotkey by pressing it, and can clear one or reset it to default.
- A hotkey needs Ctrl, Alt or Meta, or is a function key. AltGr combinations are not matched, so typing special characters keeps working. Windows reports AltGr as Ctrl+Alt, so a hotkey cannot have both.
- The same combination cannot be assigned twice; the options page names the conflict.
- Pin, and the popup half of the toggle, only act on Poplet's own popups.
- The options page states where hotkeys cannot work: browser pages, the extension stores, and while the address bar has focus. The context menu and toolbar icon are the way in there.

### Site rules and settings

**SITE-1 Blocked sites.** A list of hostnames, each covering its subdomains. On a page of a blocked site, modifier+click, drag, double-tap, long press and a click in a pinned tab do nothing. The context menu and hotkeys still work. The rule looks at the page where the trigger happens, not at the link's destination. In an iframe, the site of the iframe and of every page around it counts.

**SET-1 Options page.** One full page, opened from the toolbar icon by default, with Basic and Advanced groups. It holds the options named in this document and no others, about 30.

- Basic holds modifier+click, the context menu, the toolbar icon, hotkeys, closing, position and size, and engines. Advanced holds the rest.
- A change applies to open tabs without reloading them.
- Settings sync through the browser. Missing or invalid values fall back to the default for that setting only.
- Fully usable by keyboard and screen reader, and follows the system's light or dark theme.

**SET-2 Privacy.** Poplet makes no network requests of its own and collects nothing.

**SET-3 Language.** Interface, repository and store listing are in English.

**SET-4 Settings file.** The options page exports all settings to a JSON file and imports one. An import applies at once. A setting that the file misses, or has no valid value for, stays as it is, and the page names the second kind. A file without any setting, or one that would give two actions the same hotkey, changes nothing. Per-site sizes stay on the device (POS-2) and are not in the file.

## Implementation decisions

- Plain JavaScript, no build step, no runtime dependencies. The `extension/` folder is what gets loaded unpacked and what gets zipped.
- The service worker is stopped after about 30 seconds idle. Register every listener synchronously at the top level, and keep no state in globals: open popups and the closed list live in `storage.session`, settings in `storage.sync`, per-site sizes in `storage.local`. This class of bug is why the reference extension forgets sizes and stops reacting to maximize.
- Read-modify-write on stored state is serialized, so two popups closing together do not lose an update.
- A page in a popup that an extension opened matches `display-mode: standalone`; one in a tab or a site's own popup does not (tried in headless Chromium and Edge 159). Only pages that match ask the service worker whether they are in a Poplet popup. With OPEN-7 on every page asks, because a page cannot see that its tab is pinned.
- Display bounds come from `chrome.system.display`, not from the page.
- Reopen keeps its own list. `chrome.sessions` reports a closed popup as a normal window.
- Placement, engine URL building, settings validation, site matching and hotkey matching are pure functions with no `chrome.*` calls, so they can be tested directly.
- Permissions: `contextMenus`, `storage`, `system.display`, and access to all sites. All-sites access is what lets the triggers work; adding any other permission needs a reason in the pull request.
- This is a rewrite. If code is copied from the reference extension (MIT), its copyright notice goes into the repository.

## Verified on Edge 159

Checked in headless Edge with a throwaway extension on 2026-12-24:

- A tab moved into a popup and back with `tabs.move` keeps its JavaScript state and form input, although the documentation says tabs only move between normal windows.
- `windows.onBoundsChanged` fires for a popup on resize and on maximize.
- Left alone, `window.open` and a `target="_blank"` link in a popup open a foreground tab in the normal window. Its `openerTabId` is the popup's tab, and it can be moved into a new popup, so OPEN-4 is feasible.

Checked in a visible Edge 159.0.4402.55 window with a temporary profile on 2026-12-24. `window.open` and `target="_blank"` were each repeated 20 times, 10 of them moving the tab into a new popup:

- The normal window does get focus before the tab can be moved. The order was the same every time:
  1. `tabs.onCreated` and `tabs.onActivated` in the normal window.
  2. `windows.onFocusChanged` for the normal window, 5 to 22 ms later. A `WINDOW_ID_NONE` comes just before it (`window.open`) or about 20 ms after it (`target="_blank"`).
  3. If the tab is moved: `windows.onCreated` for the new popup (60 to 150 ms), `tabs.onDetached`, `tabs.onAttached`, then focus on the new popup (100 to 210 ms).
- Exception: in one run the normal window already had focus when the page opened the tab, so no focus event for it followed.
- Middle click and Ctrl+click in a popup open a background tab (`active: false`) and also bring the normal window to the front, 8 to 19 ms after `tabs.onCreated`. Ctrl+Shift+click opens a foreground tab and gives the same events as `window.open`, so it ends up as a popup too.
- `openerTabId` is missing from the tab that `tabs.onCreated` delivers. `tabs.get` on the same tab right afterwards returns it, unless the opener has closed by then: a tab forgets its opener. The opener is then the popup whose tab was still there when the new tab was created and is gone now, unless Poplet was closing that popup. A popup that closed first is not the opener: its `tabs.onRemoved` comes before the `tabs.onCreated` of the new tab.
- With no normal window open, the browser puts the tab in a new one, in front, also for middle click and Ctrl+click. In `tabs.onCreated` such a tab has `status: 'loading'` when the user opened it and `status: 'complete'` when a script did (headless Edge and Chromium).
- A tab that closes at once can be gone before the lookup when the service worker had to start first. Its opener is then unknown, and it can be from any open popup. With two tabs opened in one go, only the second is still active by then; the tab in each `tabs.onCreated` says `active: true`.
- A focus change made on purpose comes alone, with no `tabs.onCreated` before it.

So auto-close recognises the focus change that a popup's new tab causes by the event before it: when a tab is created whose opener is in a popup, the next focus on a normal window within one second is not the user going back, and closes nothing. That holds for background tabs too. Read the opener with `tabs.query`, which also shows which popups still have their tab, and make the focus handler wait for that lookup, because the focus event can arrive before it finishes.

## Testing

Test behaviour a user could see, not internals.

- **Unit** (`node --test`): the pure functions above. Include negative display coordinates, a popup larger than the work area, and the ENG-1 example string.
- **End to end** (Playwright with its bundled Chromium, the only dev dependency): load the real extension against local test pages. Cover each trigger on and off, OPEN-4, CLOSE-1 to CLOSE-4, toggling there and back with form input intact, reopen, pin, blocked sites, and rebinding a hotkey. At least one test stops the service worker between opening a popup and resizing, maximizing or closing it.
- **By hand on Edge before a release**: drag and drop against Edge's split view, two displays with different scaling, page zoom other than 100%, and default hotkeys against Edge's own.
- CI runs unit and end-to-end tests on every push.

## Out of scope

Firefox. The Chrome Web Store. AI features, reader mode, hover previews, in-page iframe previews, a custom image viewer, prefetching, telemetry. Always-on-top: extensions cannot set it.

## Release

1. Load unpacked on Edge and use it daily for one to two weeks.
2. Publish on Edge Add-ons: zip of `extension/`, listing text, screenshots, a justification for each permission, and a short privacy statement. First check that the name is free there.
