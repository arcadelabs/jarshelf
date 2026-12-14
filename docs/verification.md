# Local verification

Run these commands from the repo root after `npm ci`. They use a local Worker with fresh bindings.

- `npm run typecheck` checks the Worker and UI types. `npm test` runs the unit and local Worker suites.
- `npm run verify:ui` checks setup, login, mobile and desktop layouts, keyboard navigation and search. Set `BROWSER_BIN` to a Chromium browser executable if you don't use Edge on macOS or Chromium on Linux. Set `LIGHTHOUSE_CLI` to the path to Lighthouse's JavaScript CLI to also check accessibility.
- `npm run test:compat` checks that a 60 MB upload succeeds and a 101 MB upload is rejected. With a JDK, Maven 3.9 and Gradle 8 and 9, it also publishes and resolves releases and snapshots. Set `MAVEN_BIN`, `GRADLE_8_BIN` and `GRADLE_9_BIN` if those binaries aren't on your path.
- `npm run test:compat:paper` builds a small Paper plugin with Gradle and resolves its dependencies through Jarshelf. It needs a JDK, Gradle 9 and access to the Paper Maven repository.
- `npm run compat` runs the compatibility checks with a receipt and reports skipped tools.

The UI runner and `npm run compat` write receipts to `.wrangler/receipts/` by default. Set `JARSHELF_RECEIPTS_DIR` to save them elsewhere.
