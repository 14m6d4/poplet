# Poplet

A Chromium extension that opens links, images, searches and pages in popup windows.

## Language

### Windows

**Popup**:
A browser window without tabs or toolbar that Poplet opened. Always a real window, never an overlay in the page.
_Avoid_: Preview, peek, modal, dialog

**Link popup**:
A popup opened from a link, an image or a search. Disposable: auto-close applies to it. A duplicated page is a page popup, not a link popup.
_Avoid_: Preview popup

**Page popup**:
A popup made from the current tab, moved or duplicated. Never closed by auto-close.
_Avoid_: Tab popup, detached tab

**Foreign popup**:
A popup window Poplet did not open, such as a site's sign-in window. Poplet leaves it alone.
_Avoid_: External popup, site popup

**Source window**:
The browser window a popup was opened from.
_Avoid_: Main window, parent, opener

**Source page**:
The page a popup was opened from. It is the page that gets dimmed.
_Avoid_: Origin, parent page

**Pinned tab**:
A tab that the user pinned in the tab strip of the browser. Has nothing to do with Pin, which is about popups.
_Avoid_: Pinned page

### Opening

**Trigger**:
A way to open a popup with the mouse, the modifier key or a menu: modifier+click, context menu, drag, double-tap, long press, a click on an outside link in a pinned tab, toolbar icon.
_Avoid_: Gesture, activator

**Hotkey**:
A key combination handled by Poplet and set on its options page. Not a trigger.
_Avoid_: Shortcut, command

**Modifier**:
The one key (Shift, Ctrl or Alt) shared by modifier+click and double-tap.

**Engine**:
A named URL template with `%s` where the selected text goes. Covers search and translation alike.
_Avoid_: Search provider, translator

**Outside link**:
A link to another hostname than that of the page it is on, not counting a leading `www.`. A link from `mail.example.com` to `docs.example.com` is one.
_Avoid_: External link, cross-site link

**Blocked site**:
A hostname, with its subdomains, on whose pages the mouse and double-tap triggers are off.
_Avoid_: Blacklist, disabled domain

### Popup life

**Auto-close**:
Closing link popups because a normal window got focus.
_Avoid_: Blur close, dismiss

**Pin**:
Marking a popup so auto-close skips it. Does not keep it above other windows.
_Avoid_: Lock, keep open, always on top

**Size preset**:
A size that the context menu of a popup gives it: mobile, half screen or default.
_Avoid_: Layout, snap

**Promote**:
Turning a popup into a normal tab, keeping its page state.
_Avoid_: Expand, open in main window

**Toggle**:
The hotkey action that makes a page popup from a tab, or promotes a popup.

**Reopen**:
Opening the most recently closed popup again.
_Avoid_: Restore, undo close

**Dim**:
Darkening the source page while its popup is open.
_Avoid_: Backdrop, overlay
