# Turning a page into a popup moves the live tab

The reference extension reopens the URL in a new popup by default, which loses form input, scroll position and playback. Poplet moves the tab itself, with `windows.create({ tabId })` on the way out and `tabs.move` on the way back, and offers duplication as an option.

The Chrome documentation says tabs can only be moved to and from normal windows. In practice the round trip works and keeps page state: verified on Edge 159 on 2026-12-24, and the reference extension also ships the popup-to-window direction. An end-to-end test must cover the round trip, because a browser update could start enforcing the documented rule.

## Consequences

- A page popup holds the user's only copy of that page, so auto-close never closes it. Esc does, because pressing it in the popup is deliberate.
