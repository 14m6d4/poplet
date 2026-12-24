# Popups are real windows, not in-page overlays

Many newer link-preview extensions draw an iframe over the page, which looks smoother. To embed arbitrary sites they strip `X-Frame-Options` and `Content-Security-Policy` headers, which weakens the browser's protection, and some sites still refuse to load. Poplet opens real popup windows with `chrome.windows.create`, so every site works, sign-ins behave normally and no security header is touched.

## Consequences

- The window frame belongs to the browser: Poplet cannot add buttons to it, so pin and promote live in hotkeys and the context menu, and the pin marker is a title prefix.
- Always-on-top is not possible.
