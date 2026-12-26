# End-to-end tests

`test/e2e/fixtures.js` has the browser, the test site and the helpers named here, each with a comment. This page holds what a passing run does not show.

## Starting a browser

Start every browser through `fixtures.js`, throwaway probes included, or give it the profile of `newProfile()`. On Windows a new Chromium or Edge profile without it counts as a failed sign-in, and ten of them lock the user out of the account.

## Races with the service worker

The tests act faster than a user can, so a step has to wait for the state it needs. A test that skips this passes on a quiet machine and fails in CI.

- **A page is ready** when its content scripts have read the settings, and the last change of them: `ready(page)`. `page.goto`, `page.reload` and `page.bringToFront` of the `page` fixture already wait for it. After a change of an option, call one of them before you act in the page.
- **A page in a popup is ready** once it has also been told that it is in a popup: `ready(popup, { inPopup: true })`. Before that, Esc and plain clicks go to the page. `openLinkPopup` waits for it; call it yourself after the popup has gone to another page.
- **The options page is ready** when its settings are filled in. The `options` fixture and its `reload` wait for it.
- **A page that opens as a popup has no iframe.** Playwright now and then waits forever for one that is there from the start. Add it afterwards with `addFrame`.
- **Find a new popup** by its id with `newPopupId`. A count can still include one that has just closed.
- **Before `stopWorker`**, wait until the popup is on record (`popupIds`).
- **After `stopWorker`**, an evaluate can run before the browser events that started the worker. Wait for the effect of the event first.
- **Navigate from `evaluate`** inside a `setTimeout`: `evaluate(() => { setTimeout(() => history.back()); })`. Otherwise the page can be gone before the call has answered.
- **A tab opened by a script** has no address for its first milliseconds.

## Focus

Headless Chromium does not report focus, so `focusWindow` sends the event itself. A test that passes headless therefore does not show what real focus does. After a change to auto-close, dimming or links in a popup, also run the tests it touches in visible windows:

```sh
HEADED=1 npx playwright test links-in-popup auto-close dim --workers=1
```

This opens windows on the user's screen and needs it unlocked and left alone, so tell them first.

## Traces

CI keeps the trace of a failed test in the `test-results` artifacts. Local runs record none, because it slows down every test. To get one, run the failing test again with `--trace=retain-on-failure`.

## Before you push

While you work, run the test files your change touches. For the full suite, push the branch and wait for CI, which splits the tests over several machines. Do not merge or report the work as done before CI has passed. Run the full suite locally only when you cannot push, or when the change is about Windows.

Repeat each test you added or changed under load. CI does the same with every test file that differs from `main`.

```sh
npx playwright test esc.test.js:8 --repeat-each=20 --workers=8
```
