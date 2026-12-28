# LedgerBoard Testing Standard

This is the contract every change to LedgerBoard follows. It describes what each test layer
proves, where its tests live, how to run it, and when a change is required to add to it.

The short version: **every change adds or updates a test at the layer that owns the behavior it
changes.** If a change genuinely cannot be tested, the pull request has to say why.

## The layers

| Layer | Proves | Lives in | Local command | CI job |
| --- | --- | --- | --- | --- |
| Unit | The Markdown domain model: parsing, serializing, validation, moves, history, analytics | `test/unit/` | `npm run test:unit` | `unit-tests` |
| Tooling | The repository's own automation cannot silently regress: workflows, scripts, exception registers | `test/tooling/` | `npm run test:tooling` | `unit-tests` |
| Webview | The rendered board a user actually clicks: rendering, editing, drag and drop, filtering, error recovery, accessibility, responsiveness and Linux visual baselines | `test/webview/specs/` | `npm run test:webview` | `webview-tests` |
| Browser compatibility | Standalone board journeys and file/drag regressions in Playwright-patched Firefox and WebKit; not VS Code Electron | `test/webview/specs/smoke.spec.mjs`, `test/webview/specs/browser-compat.spec.mjs` | `npm run test:browser-compatibility` | `browser-compatibility` |
| Integration | The extension inside a real VS Code host: activation, commands, the file system, watchers, stale-write rejection | `src/test/` | `npm run test:integration` | `integration-tests` |
| Packaging | The VSIX a user installs contains exactly what it should | `test/packaging/` | `npm run test:packaging` | `packaging` |
| VS Code UI smoke | The exact installed packaging-job VSIX works through the editor UI, with real disk writes and watcher refreshes | `src/ui-test/` | `npm run test:vscode-ui` | `vscode-ui-smoke` |
| Performance | Board operations stay inside their budgets as boards grow | `test/performance/` | `npm run test:performance` | `performance` |

Run everything with `npm run test:all`, or `npm run preflight` to include the static checks.
For cold-start measurements and the opt-in local VS Code trace, see
[startup performance](startup-performance.md).

## Chromium board smoke matrix

The existing `webview-tests` job runs `npx playwright test` with no project filter, so it includes
the full default suite and these dedicated Chromium projects:

| Project | Viewport | Theme |
| --- | --- | --- |
| `chromium-smoke-390-light` | 390x844 | Light |
| `chromium-smoke-390-dark` | 390x844 | Dark |
| `chromium-smoke-768-light` | 768x1024 | Light |
| `chromium-smoke-768-dark` | 768x1024 | Dark |
| `chromium-smoke-1280-light` | 1280x720 | Light |
| `chromium-smoke-1280-dark` | 1280x720 | Dark |
| `chromium-smoke-1920-light` | 1920x1080 | Light |
| `chromium-smoke-1920-dark` | 1920x1080 | Dark |

Each project runs `test/webview/specs/smoke.spec.mjs`. It loads the deterministic harness
board; creates, edits and moves a ticket; checks saved `BOARD.md` and `KANBAN-HISTORY.md`; reloads
the board through its action menu and reopens the ticket; and exercises search, combined filters
and analytics overview/detail drilldowns without changing persisted files. The matrix uses the
Desktop Chrome device with explicit viewport sizes, not mobile emulation; the responsive board UI
still adapts to narrow widths. The harness mirrors the VS Code host's light/dark body classes so
the board's theme styles are exercised, not only the browser media preference.
Only `chromium-smoke-1280-light` also runs `test/webview/specs/browser-compat.spec.mjs`; its
cross-browser file, drag and gallery controls run once in Chromium, not in every viewport.

`chromium-dark` runs the other specs except responsive, smoke, browser compatibility and visual baselines; `chromium-light`
still runs only rendering and label colors; `chromium-narrow` still runs only responsive at
620x900; `chromium-visual` runs only the Linux visual baselines. The default suite does not run
Firefox or WebKit. Run `npx playwright test --project='chromium-smoke-*'` for just the Chromium
matrix, or `npx playwright test --project='chromium-smoke-*' --repeat-each=3` to repeat it.
Run `npx playwright test --repeat-each=3` to verify all webview specs, including the matrix.
The smoke spec explicitly disables retries in every environment; the rest of the
suite retains the general policy of one retry in CI and none locally. A first-attempt smoke
failure is never silently accepted.

The `webview-tests` job also runs `test/webview/specs/pages-production.spec.mjs` in
`chromium-dark`. It builds the real committed Pages artifact in a temporary directory, gets a
free port, and runs the same `scripts/check-pages-production.js` CLI as release promotion
with `--preview`. It checks the reported build revision and removes the temporary artifact.
`test/webview/specs/press.spec.mjs` in that job holds real mouse, touch and Space presses across
board and gallery redraws and inspector changes, then verifies the action and latest content appear
after release. Mouse and Space clicks also verify that board rename, gallery search clearing, and
the Format tab redraw immediately and can use the new elements before the queued outside redraw
runs in the next frame. Lost focus or a finger scrolling away releases a held control without
waiting for a missing key or pointer release, and typing in quick add remains uninterrupted.
The same spec keeps project-menu, save-action and sample-button text stable through identical
updates during a press. `first-paint.spec.mjs` holds a project response between a real
Continue press down and up; `project-together.spec.mjs` holds a save answer or refuses the
next transaction after commit, then reopens the project and checks its ticket and history once.
`test/webview/specs/column-editing.spec.mjs` checks that the editor stays inside its column and
does not move its cards at 1280, 1024, and 390 pixels.

## Standalone browser compatibility and accessibility

`firefox-smoke` (Desktop Firefox) and `webkit-smoke` (Desktop Safari) are opt-in Playwright
projects; they run `test/webview/specs/smoke.spec.mjs` and `test/webview/specs/browser-compat.spec.mjs`
once per engine at 1280x720 with the light theme. They also run `project-onedrive.spec.mjs` and
`first-paint.spec.mjs` for standalone recovery and first paint. They are Playwright-patched
engines, not an installed Firefox or branded Safari, and they exercise the standalone harness
rather than VS Code Electron. The separate Ubuntu
`browser-compatibility` job installs both engines and their system dependencies; if hosted setup
fails, it retries the same selection in the matching
`mcr.microsoft.com/playwright:v1.66.0-noble` image as a non-root user with Node 22. It never runs
the full Chromium suite or the Linux visual baselines.
The OneDrive ticket collision spec holds an editor save through a cloud rename and checks that
both tickets and the linked diagram's new shape survive.

```sh
npx playwright install --with-deps firefox webkit
npx playwright test --project=firefox-smoke --project=webkit-smoke
npm run test:browser-compatibility
npx playwright test test/webview/specs/accessibility.spec.mjs --project=chromium-dark
npx playwright test test/webview/specs/pages-production.spec.mjs test/webview/specs/press.spec.mjs --project=chromium-dark
```

`npm run test:browser-compatibility` installs the two binaries and runs their selected specs.
It is part of `test:all` and `preflight`; the raw default `npx playwright test` remains
Chromium-only. The accessibility spec uses `@axe-core/playwright` to scan the rendered board,
ticket panel, all three settings panes, and overview and detailed analytics for WCAG 2.0/2.1
A/AA in both light and dark host themes. The existing keyboard, focus restoration, and
accessible-name tests remain enabled.

The same smoke spec exercises the Pages service worker's first visit, same-version metadata
arriving late, a real update discovered in an earlier visit, and an update found by the browser
while a tab stays open. The page does not request repeated update checks itself.
It verifies that the dot, notice, and **Reload to update** stay usable, and that WebKit does not
frame the whole ticket panel when a mouse opens it while keyboard focus still frames its controls.
These checks run in `browser-compatibility` for Firefox and WebKit as well as in the Chromium
smoke matrix.

## Linux Chromium visual baselines

`test/webview/specs/visual-baselines.spec.mjs` captures only `#appShell > main` at 1280x720 and 620x900
and `#cardDialog` after opening a populated ticket. The project fixes the light theme, hides
the caret and disables animations. It waits for `document.fonts.ready` so the bundled
Schibsted Grotesk and Atkinson Hyperlegible Mono fonts load before capture. CI also verifies
Ubuntu's `fonts-liberation` package for fallback scripts. Board and ticket captures wait for
the initial load toast to disappear; no fixed sleep or masked overlay is used. The baselines
are stored next to the spec, without a project name, as `*-linux.png`. The spec skips non-Chromium
engines and non-Linux hosts; it is not a cross-platform screenshot contract.

```sh
npx playwright install chromium
npx playwright test --project=chromium-visual
npx playwright test --project=chromium-visual --update-snapshots
```

Generate and compare baselines on GitHub's public `ubuntu-latest` runner, which is the
reference environment. To refresh them there, dispatch the branch containing the change:

```sh
gh workflow run ci.yml --ref <branch> -f update-visual-baselines=true
gh run list --workflow ci.yml --branch <branch>
gh run download <run-id> -n visual-baselines -D test/webview/specs/visual-baselines.spec.mjs-snapshots
```

Review and commit the three PNGs in that directory. The opt-in generation runs three repetitions
with one worker to avoid concurrent writes to the same snapshot. The regular `webview-tests`
job compares the committed baselines with the same Chromium project; generating them is opt-in
and never silently updates snapshots in a normal run. On a local Linux machine, install `fonts-liberation`
and verify `fc-match 'Liberation Sans'` and `fc-match 'Liberation Mono'` before generating
snapshots. Local non-Linux runs may skip this project without hiding the scans or smoke tests.

## Choosing the right layer

Pick the cheapest layer that can actually fail when the behavior breaks.

- Changing how a card, column, config value, or history event is parsed, validated, or written?
  **Unit.** These tests are pure, fast, and run against `src/webview/board-model.js` directly.
- Changing a workflow, an npm script, a repository policy file, or a generator script?
  **Tooling.** Add a guard so a future edit that breaks the contract fails a test instead of
  failing a release.
- Changing anything the user sees or interacts with in the board panel? **Webview.** The static
  harness renders the generated `media/index.html` from the maintainable `src/webview/` sources
  against a fixed fixture, so a spec failure means a user-visible regression.
- Changing activation, a command, file reading or writing, or the watcher? **Integration.**
- Changing `.vscodeignore`, `package.json` contributions, or the build output? **Packaging.**
- Changing the installed-extension or editor UI workflow? **VS Code UI smoke.** It installs an
  existing VSIX, not the checkout, and drives the command palette and board webview in a real editor.
- Changing an algorithm whose cost grows with board size? **Performance**, plus unit tests for
  correctness.

A change that touches the domain model and the UI needs a test at both layers. The unit test pins
the rule and the webview test proves the rule reaches the screen.

## Fixtures

Shared fixtures live in `test/fixtures/board-fixtures.js`. Use them instead of hand-building
Markdown in a test file.

`withColumn()` **throws when its anchor is missing**. This is deliberate, and it exists because of a
real failure. A fixture once used `String.prototype.replace` against a heading that a later change
had reworded. `replace` returns the original string when the needle is absent, so the fixture
silently produced an empty column and two analytics tests failed with a confusing off-by-one that
pointed at the analytics code rather than the fixture. A fixture that cannot build what it promised
must fail loudly at the point of construction, never return something plausible.

The webview harness uses its own deterministic fixture in `test/webview/harness/bundle.mjs`: fixed
card identifiers, a fixed accent color, and `Etc/UTC`. Never introduce `Date.now()`,
`Math.random()`, or the local timezone into a fixture.

## Writing a good test

- **Name the behavior, not the function.** `rejects a stale write when the file changed on disk`
  beats `test save 2`.
- **Assert the observable behavior.** Assert the Markdown that gets written, the event appended to
  the ledger, or the element the user sees. Do not assert on internal call counts.
- **One reason to fail.** When a test fails, its name should already tell the reader what broke.
- **Give the failure a message.** `assert.ok(x, 'The watcher never reported KANBAN-CONFIG.md')` is
  worth far more to whoever reads the failure than a bare `assert.ok(x)`.
- **Explain a non-obvious assertion with a comment**, especially when it encodes a subtlety such as
  a boundary condition or an operating-system behavior.
- **No sleeping for a fixed duration to "let things settle".** Poll for the condition with a
  deadline, or use a Playwright web-first assertion, which retries automatically.

## Determinism and flaky tests

A flaky test is worse than a missing test, because it teaches the team to ignore a red build.

- The webview suite is verified with `npx playwright test --repeat-each=3` before any spec change
  merges. Zero flakes is the bar.
- CI retries a webview test once, purely to keep an infrastructure hiccup from blocking a merge.
  A test that only passes on the retry is a bug to fix, not a result to accept.
- If a test must be quarantined, mark it with `test.fixme` and open an issue with an owner and a
  date. A quarantined test that outlives its issue gets deleted, not ignored: an always-skipped
  test is dead code that implies coverage it does not provide.

## Installed VS Code UI smoke

Run `npm run test:packaging` first to produce the exact current-version VSIX, then
`npm run test:vscode-ui`. The latter compiles `src/ui-test/board.spec.ts` to
`out/ui-test/board.spec.js` and drives ExTester through `get-vscode`, `get-chromedriver`,
`install-vsix -f <VSIX>`, and `run-tests`; it does not repackage or load source. To use a different
artifact, set `LEDGERBOARD_UI_VSIX` to its single literal path. `CODE_VERSION` defaults to
`latest` (the stable stream); set it to `1.103.0` to pilot the declared minimum. Linux
automatically wraps the UI runner in `xvfb-run -a` with a 1024x768 screen when no display is set.
Windows and macOS run directly. The runner keeps downloads in an OS temporary directory and creates a disposable,
single-folder empty workspace for each run.

CI downloads `ledgerboard-vsix` from `packaging` and runs the same explicit ExTester commands on
Ubuntu, Windows and macOS with stable VS Code, plus Ubuntu with `1.103.0`. The minimum is a
best-effort ExTester pilot outside its latest-three guarantee; `integration-tests` independently
requires that same minimum with `@vscode/test-electron`. Each matrix cell uploads failure
screenshots, JSON reports, editor/ChromeDriver logs and the disposable workspace separately.
To reproduce CI's individual commands locally, set `TEST_RESOURCES`, `EXTENSIONS_FOLDER`,
`LEDGERBOARD_UI_WORKSPACE` and `LEDGERBOARD_UI_VSIX`; `npm run test:vscode-ui -- prepare` checks
the explicit VSIX and prepares the empty workspace without downloading or installing anything.

The smoke test checks the installed identity and packaged entry point before any command. It
opens the empty folder, runs `LedgerBoard: Initialize Board in Folder` through the command
palette, creates, edits and moves a ticket in the HTML dialogs, and checks `BOARD.md` and
`KANBAN-HISTORY.md` on disk. It reloads/reopens the board to check persistence, then changes a
file externally and waits for the open UI to refresh through the watcher without clicking reload.

## Coverage

`npm run test:coverage` runs the unit and tooling layers under the Node coverage reporter and
enforces `scripts/coverage-policy.json`.

The thresholds are a **ratchet**. When a change raises the measured baseline, raise the thresholds
in the same pull request so the gain cannot silently erode. Lowering a threshold needs an explicit
justification in the pull request description, and reviewers should treat it as a red flag.

Coverage measures the domain model and the repository scripts, which are the parts where an
untested branch turns into corrupted Markdown. It is a floor, not a goal: a change that lifts the
percentage without asserting anything meaningful has made things worse.

## CI

Each layer is an independent job with a stable name, so a red build names the layer that broke
rather than requiring a reader to work it out from a log.

The single required status check is **`quality`**. It depends on every layer and fails when any of
them fails. Adding a new layer means adding a job and listing it under `needs:`; branch protection
never has to change. `test/tooling/ci-workflow.test.js` enforces that contract, along with SHA
pinning, least-privilege permissions, per-job timeouts, and the rule that a push to `main` is never
cancelled by a newer run.

On a pull request, CI validates the merge result. On a push to `main`, CI validates the exact
commit that landed, which is the evidence the release workflow later gates on. The release path
reads those recorded results instead of re-running the suites, so a merge does not pay for the same
validation twice.

## The rule for every change

Before opening a pull request, answer these:

1. Which layer owns the behavior I changed, and did I add or update a test there?
2. Does that test fail if I revert my change? (If not, it is not testing my change.)
3. Did I fix a bug? Then there is a test that reproduces it, and it fails without the fix.
4. Did coverage move? Then the thresholds moved with it.
5. Did I change a workflow, a script, or a policy file? Then there is a tooling guard for it.
