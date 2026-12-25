# Cold-start performance

The board is the first usable view. Opening it must not wait for the hidden Diagram Studio,
analytics, or settings. The three board Markdown files are still read from the current workspace
and validated before the first ticket action; a request arriving during that read is queued.
Overlapping selections and refreshes use the latest request only; a superseded read cannot
publish stale data or release a queued ticket.
The standalone app keeps the same one-file offline contract; Home and workspace navigation remain
available before the optional Studio assets load.

The hosted start page paints from its first HTML response. Its sample boards, linked pictures,
and Markdown are generated from the same data and renderer used by the interactive demos; no
network requests are needed. The headline's font is in the head; the ticket-number font follows
the opening text and precedes the first demo so its numbers have their final face at first paint.
Direct board and diagram addresses and the VS Code panel instead show a quiet waiting state until
their real content is ready. The header reserves its final widths in font-relative units so a
fallback font cannot move it. The start page remembers a returning project's name and workspace
in this browser; its aliases resume the same project in the background without moving the page or
focus. If a file, folder, or permission is unavailable, the start page keeps its Continue control;
pressing it shows the recovery action. Direct board addresses show that recovery immediately.
Continue waits for the project before opening it. The split-response browser test holds the second
half of the built Pages HTML and can separately hold project storage or folder permission to check
the first paint, early controls, and takeover without relying on a slowed network:

```sh
npx playwright test test/webview/specs/first-paint.spec.mjs --project=chromium-dark --repeat-each=3
```

## Baseline and bottleneck

The generated webview is a single 2.68 MB HTML file. Before this change, it eagerly compiled
about 1.58 MB of optional Diagram Studio JavaScript, parsed its three styles, mounted the hidden
canvas and gallery, and computed hidden analytics before the first board action. The board also
validated the same freshly read bundle twice in the extension host.

Seven Chromium samples with 100 additional fixture tickets (106 tickets total), no CPU throttle,
on Node 22.24.0:

| Local measurement | Before | After |
| --- | ---: | ---: |
| Board script reached | 157.3 ms | 127.0 ms |
| Webview initialization | 19.0 ms | 2.3 ms |
| Hidden Studio initialization | 16.6 ms | not run |
| Hidden analytics | 5.6 ms | not run |
| First usable board action (DOM ready) | 189.1 ms | 147.9 ms |
| First ticket dialog click, including browser automation | 48.5 ms | 51.6 ms |
| Warm ticket dialog click | 36.0 ms | 44.2 ms |
| Navigation through first action, wall time | 314.4 ms | 290.6 ms |

The first usable board action improved by 41.2 ms (21.8%). The first and warm click samples remain
in the same tens-of-milliseconds range; these include Playwright click and rendering overhead.
The harness validates fixture data in the browser before dispatching it; that is not a measurement
of VS Code disk I/O. The opt-in host trace below captures actual workspace reads.

## Repeatable checks

Use Node 22.24.0. The profiler starts its own local harness, opens a fresh Chromium context for
each sample, uses deterministic fixture cards, and prints median timings and observed long tasks:

```sh
npm run build:webview
node scripts/profile-startup.mjs --repeat=7 --cards=100
node scripts/profile-startup.mjs --repeat=5 --cards=1000 --cpu=4
```

If the default Node is not 22, use:

```sh
npx --yes --package=node@22 -c "node scripts/profile-startup.mjs --repeat=7 --cards=100"
```

Use `--help` for bounded options. `--cards` adds tickets to the shared six-ticket harness fixture;
`--cpu` is Chromium CPU throttling (1 is unthrottled). The output reports HTML bytes, navigation,
webview startup, fixture-host validation, webview parsing/rendering, first action readiness,
first/warm dialog clicks, and long tasks. Compare several runs on the same machine and settings;
wall time includes browser navigation and automation overhead. The generated HTML is checked in,
so a fresh checkout can profile it without rebuilding; rebuild after source changes.

The performance layer enforces a 750,000-byte critical-script budget and verifies that the
optional Studio scripts and styles remain inside the same offline file:

```sh
npm run test:performance
```

The webview cold-start regressions also verify that hidden views do not initialize, a queued first
ticket action uses data changed during the host read, and optional Studio assets load once:

```sh
npx playwright test test/webview/specs/cold-start.spec.mjs --repeat-each=3
```

## Local VS Code trace

Set `LEDGERBOARD_STARTUP_PROFILE=1` in the environment before launching VS Code, then open
**View > Output** and choose **LedgerBoard Startup**. An already-running VS Code process does not
inherit a new shell variable. Unset the variable or set it to `0` to disable the trace.

The trace records only fixed stage names and elapsed milliseconds: activation registration,
command start, panel creation, HTML read/assignment, webview readiness, data read/validation,
load posting, and the first ticket request/post. The webview adds `webview-start`,
`webview-ready`, `board-load-start`, `board-parsed`, `board-rendered`, and `first-action-ready`.
Optional `diagrams-*` and `analytics-*` stages appear only when used. It does not collect board
content, paths, credentials, or telemetry, and it does not create an output channel when disabled.
