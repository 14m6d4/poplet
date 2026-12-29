# Classic scripts with one namespace and factory functions

Poplet has no build step and no runtime dependencies. Manifest V3 content scripts cannot use static ES `import`, and headless Windows E2E runs wrap the background service worker via `importScripts` (`copyWithDisplay` in `test/e2e/fixtures.js`).

Previously, scripts shared top-level bindings implicitly by load order in `manifest.json`, `options.html`, and `no-page.html`, and library files copied exports onto `globalThis` when loaded under Node. That made missing-script bugs silent until runtime (such as `no-page.html` throwing `ReferenceError` on `keydown`) and left tests unable to instantiate modules with fake dependencies.

Every module instead registers a factory or helper object on a single internal namespace (`globalThis.Poplet`) and exports the same symbol under CommonJS (`if (typeof module === 'object') module.exports = ...`) for `node:test`. Modules receive collaborators through factory parameters rather than reading ambient globals.

## Consequences

- Background, page, options, and `no-page.html` all use one script-loading model with no bundler and no dual ESM/classic split.
- Every deep module can be instantiated and tested in isolation under `node:test` without mutating `globalThis` or monkey-patching `chrome.*` in a live service worker.
- Entry scripts (`background.js`, `content.js`, `options.js`) remain thin adapters that wire browser APIs into the module factories; E2E helpers inspect page readiness through a single read-only hook (`globalThis.Poplet.pageState`) instead of loose globals.
