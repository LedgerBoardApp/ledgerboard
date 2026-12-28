# Releasing

LedgerBoard releases are manually prepared and then automated. A maintainer dispatches the
`Prepare release` workflow when a batch is ready. Release Please creates a release pull request and
the maintainer squash-merges it through the normal gate after required checks pass. That merge is the
decision to ship; everything after it is unattended.

A pull request merge is not a release. Releasable changes, including web-only user-facing changes,
accumulate on `main` under the Conventional Commit rules below until the maintainer prepares and
merges a release. Release Please is the only authority for the version number and changelog, and
one versioned GitHub Release identifies the exact reviewed build on every channel.

Marketplace publication uploads the exact VSIX that the packaging step built, tested, and
checksummed. It must not repackage the workspace after creating the checksum: doing so could produce
a different Marketplace artifact than the VSIX attached to the GitHub Release.

## The path from merge to every channel

```text
Reviewed PRs -> main -> Prepare release -> checked release PR -> tag + GitHub Release
                                                                 ├─ VSIX / Marketplace
                                                                 └─ Web artifact / Pages
```

In more detail:

```text
merge a feature pull request
  -> CI validates the merge commit on main
  -> no release preparation runs

Actions -> Prepare release -> Run workflow
  -> Release Please creates or updates one cumulative release pull request

required checks complete
  -> maintainer reviews the generated notes (see "Reviewing the public notes")
  -> maintainer selects Squash and merge
  -> maintainer confirms a squash merge
  -> CI validates that merge commit
  -> Release Please creates the tag and the GitHub Release
  -> the tag is verified against the merge commit and package version
  -> in parallel:
       -> the VSIX is built, verified, published, and attached to the release
       -> the web app is built from the tag's commit, deployed to Pages, and smoke-tested
  -> each channel's outcome is reported separately
```

Four workflows own this:

| Workflow | Triggered by | Responsibility |
| --- | --- | --- |
| `Prepare release` (`prepare-release.yml`) | the maintainer, by manual dispatch | Create or update the cumulative release pull request for maintainer review. |
| `Release` (`release.yml`) | a push to `main`; the maintainer for tag repair | Ignore ordinary merges. For a verified release pull request merge, confirm the required checks, create and verify the tag, then call both channel workflows and report each outcome. |
| `Publish to Visual Studio Marketplace` (`publish.yml`) | `Release`; the maintainer to retry with a tag | Build and verify the VSIX, publish it, attach it to the GitHub Release. |
| `Pages` (`pages.yml`) | `Release`; the maintainer to retry, roll back, or build a preview | Build the web app from a published release tag, deploy it to `https://ledgerboard.app/`, and verify the served build. Untagged builds are preview artifacts only. |

## Build identity

Every shipped build describes itself with the same small metadata record. About and update notices
read this record from the running build; they never ask GitHub for the latest release at runtime.

| Field | Release build | Preview build | Development or unstamped copy |
| --- | --- | --- | --- |
| `schema` | `1` | `1` | `1` |
| `channel` | `"release"` | `"preview"` | `"development"` |
| `version` | the tag's semantic version, for example `"0.12.0"` | `null` | the installed version in a VS Code development host, otherwise `null` |
| `revision` | the tag's full commit ID on Pages; `null` in the VSIX | the full commit ID it was built from | `null` |
| `releaseUrl` | `https://github.com/LedgerBoardApp/ledgerboard/releases/tag/v<version>` | `null` | `null` |

`src/webview/build-info.js` defines and validates the contract. It is shared by the web shell, the
VS Code host, and the release tooling, so all three agree. Its rules are deliberately strict: only a
release build may carry a release URL, that URL must be the GitHub Release for its own version, and
a preview never claims a version number.

Where the running build exposes it:

- **Web app document.** `media/index.html` carries a non-executable
  `<script type="application/json" id="ledgerboardBuildInfo">` block. `scripts/pages-site.js` stamps
  it from the verified release tag or preview commit. In the page, read it with
  `window.LedgerBoardBuildInfo.current`; it falls back to an unknown development build if the block is
  missing or invalid, so a damaged or unstamped copy never borrows another version.
- **Web app service worker.** `sw.js` is stamped from the same identity. An active, waiting, or
  installing worker answers `{ type: 'ledgerboard:build-info' }` on a `MessageChannel` port with
  `{ type: 'ledgerboard:build-info', build }`. In the page,
  `window.LedgerBoardPwa.describeWorker(worker)` wraps that exchange and resolves the validated build
  or `null`; `window.LedgerBoardPwa.waitingWorker()` returns the waiting worker, if any. This is how
  an update notice can name the incoming version, including a lower version after a rollback; use
  `LedgerBoardBuildInfo.compareVersions` rather than assuming the incoming build is newer.
- **VS Code panel.** `src/buildInfo.ts` stamps the same block when the panel opens, using the
  installed extension's own `package.json` version. A Marketplace or VSIX installation runs in
  production mode and reports a release build with its release URL; a development or test host
  reports its version as a development build without release notes.
- **Standalone file.** The unstamped `media/index.html` reports an unknown development build.

The metadata travels in the existing app shell and service worker. It adds no network request,
runtime dependency, or Content Security Policy exception, and it contains no board data.

## Web app publication

The `Pages` workflow never creates a tag, GitHub Release, package version, or Marketplace update,
and it never uses the Marketplace credential. It deploys only a published, non-prerelease GitHub
Release and can run only from `main`.

- **Release promotion (`release_tag` set).** The workflow requires the GitHub Release to exist and
  be neither a draft nor a prerelease, resolves the tag to its commit, and requires that commit to
  be reachable from `main` with `quality`, `dependency-security`, `secret-scan`, and `analyze`
  succeeded on it. `npm run build:pages -- --source-ref <sha> --release-tag <tag>` then verifies
  independently that the tag points at that commit and that the commit's `package.json` version is
  the tag's version, and stamps the document and service worker with the same release identity.
  Any tag, version, or commit mismatch stops the build before anything is uploaded.
- **Preview (`release_tag` blank).** The workflow builds the selected `main` commit (blank selects
  the current one) with the same checks, stamps it as a preview, marks it `noindex`, and shows a
  visible "Preview build" notice. It uploads the files as a workflow artifact named
  `ledgerboard-web-preview-<sha>` and **does not deploy**, so a preview can never replace the
  canonical production site.

A release deployment uploads the committed self-contained `media/index.html` plus only the
allowlisted manifest, product icons, 404 page, shared-link picture and service worker from
`.github/pages/`, deploys through the `github-pages` environment, and smoke-tests the canonical origin. Repeated deployments use the
concurrency group `pages-production` so an older run cannot finish after a newer run.

The artifact and deployed checks both run `check-pages-production`:

- the served document and the controlling service worker both report the expected channel,
  version, revision, and release URL, and the cache is keyed by the exact revision;
- only the shell documents (including Diagram Studio and the legacy `/about/` alias when supplied),
  manifest, service worker, two product icons and public 404 are cached; the shared-link picture
  is served separately and is not part of the offline cache;
- local mode makes no network request for a synthetic board, connector, or analytics payload;
- the installed shell opens offline: the current landing page enters a draft Board and returns to
  Home; older rollback builds retain their welcome screen. Diagram Studio is checked when supplied;
  `/about/` opens the landing page with `/` as its canonical address, while rollback builds that
  supplied a separate About page keep their original `/about/` canonical address;
- the project chooser opens the file picker, imports a complete synthetic project, edits a
  ticket, waits for its browser copy to save and downloads the ZIP. The current landing page
  opens **Open a project** first and selects **This computer**; older rollback builds keep
  their directly visible folder button or file picker; and
- every browser context is isolated and closes without screenshots, traces, video, or a real
  board.

Before that, `check-pages-live` waits until the canonical URL serves the promoted revision, so a
CDN still serving the previous build is not mistaken for success. The deployment summary records
the version and revision the smoke check actually observed from the document and the worker, not
the values the workflow intended to deploy.

The PR `webview-tests` job runs the real `check-pages-production.js` CLI against a real built
artifact in `test/webview/specs/pages-production.spec.mjs`. It builds in a temporary directory,
uses a free port, runs with `--preview`, and removes the artifact afterward. The same command is
used by `Pages` before upload; this check now catches a changed landing-page interaction before
release day rather than waiting for promotion. The same job also exercises held presses and
immediate click redraws in the board, gallery and Format, plus column editor bounds at desktop and
phone widths. The PR `unit-tests` job also covers the build identity, rollback variants, and mocked
live-revision polling. The actual canonical and alias redirects, deployed revision, Pages artifact
upload, and `github-pages` deployment remain release-only; they require the real canonical origin
and GitHub environment.

### Web app promotion, retry, and rollback

Normal promotion needs no action: the `Release` workflow calls `Pages` with the new tag as soon as
the tag is verified, in parallel with the Marketplace.

To **retry** a failed Pages promotion without cutting a new release, fix the cause and promote the
same tag again:

```powershell
gh workflow run pages.yml --ref main -f release_tag=v0.12.0
```

To **roll back**, promote the last known-good earlier release tag the same way. The workflow
rebuilds that tag's exact commit and repeats every check, including that the canonical site now
reports the lower version and its revision. Browsers with the newer shell receive the older one as
an ordinary service worker update.

```powershell
gh workflow run pages.yml --ref main -f release_tag=v0.11.1
```

Rollback targets must be releases that contain the build identity contract. Tags published before
it have no metadata placeholders, and the build stops rather than deploying a shell that cannot
describe itself. Pages rollback changes only the application shell; it never edits, uploads,
deletes, or replaces a user's local board files or remembered directory handle. It does not change
the Marketplace, which keeps serving its own published version.

To build a **preview** for inspection without touching production:

```powershell
gh workflow run pages.yml --ref main -f commit=<full main commit SHA>
```

Keep `publisher: ricky-g` and `name: ledgerboard` unchanged for Marketplace releases. The
Pages workflow uses `$GITHUB_REPOSITORY` and has no dependency on the Marketplace credential.

## Refresh the public pictures

With Node 22 and the repository dependencies installed, run:

```shell
node scripts/refresh-public-pictures.mjs
```

Use `--pictures` for only the README images, or `--social` for only the shared-link picture.
The command opens the real sample in Chromium at a 2× pixel density and the light theme; it
uses LedgerBoard's original built-in icons, never vendor artwork. It writes `images/board.png`,
`images/diagram.png`, `images/ticket-diagram.png` and `.github/pages/social.png`.

Keep the board image at `images/board.png`: the published Marketplace page already links there.
README images must stay below 400 KB each; the shared picture is 1200 by 630 and must stay below
300 KB. The README images are not shipped inside the VSIX; GitHub serves them from `main`.
The shared picture is served at `https://ledgerboard.app/social.png` and is not cached offline.

## Manual preparation creates one release pull request

Release Please creates a **single** release pull request that covers every releasable commit since
the last release. It does not open one per feature, and ordinary feature merges do not create or
update it.

This means release velocity and release cadence are independent:

- Merge as many feature pull requests as needed.
- When the batch is ready, open **Actions**, choose **Prepare release**, and select **Run workflow**.
- Release Please calculates the version and changelog in the generated pull request.
- Wait for its required checks to pass, then squash-merge it through the normal gate. Never use the
  administrator bypass for a release.
- Nothing publishes until that manual merge is confirmed.
- There is never a 0.6.0 release and a 0.7.0 release waiting at the same time, so there is no
  situation where you skip one to get to another. If five features are merged before preparation,
  the generated release contains all five.

If more changes reach `main` while the release pull request is open, rerun **Prepare release** before
merging. Release Please refreshes the same pull request so its version, changelog, and branch include
the new commits. After a release pull request merges, later features wait for the next manual
preparation. The release already in progress continues publishing on its own.

## Version selection

The version comes from the Conventional Commit titles of the pull requests since the last release.
Squash merging uses the pull request title as the commit title, so the title is what counts.

| Title prefix | Effect |
| --- | --- |
| `feat:` | minor release |
| `fix:` | patch release |
| `perf:`, `docs:` | patch release, listed in the changelog |
| `feat!:` or a `BREAKING CHANGE:` footer | major release |
| `test:`, `refactor:`, `build:`, `ci:`, `chore:` | no release on its own |

Do not edit versions, tags, or changelog entries by hand. Release Please owns them.

## Writing the release notes

`CHANGELOG.md` ships inside the VSIX, so it is the Changelog tab on the Marketplace listing. It is
read by people who use the extension and have never seen this repository, so an entry has to say
what changed for them rather than what the work was called.

By default a squash merge produces one commit, and one commit produces one changelog entry, taken
from the pull request title. A title like `fix: harden dependency release gates` is accurate for a
maintainer and meaningless to a reader of the listing.

Two things fix that.

**Write the title as the entry you want to appear.** It is the first bullet of the release, so it
should describe the change, not the task.

**Add a nested commit block for each additional user-visible change.** Squash merges use the pull
request body as the commit message, and Release Please splits a commit message on these markers,
treating each block as a separate commit:

```text
BEGIN_NESTED_COMMIT
feat: <what a reader can now do>
END_NESTED_COMMIT
```

Each marker must be alone on its line, the block must start with a Conventional Commit prefix that
has a section in `.release-please-config.json`, and the prefix must start at the beginning of the
line. `npm run check:release-notes` validates all of that against the pull request body and runs in
`static-checks`, so a malformed block fails the build rather than silently producing nothing.

The same check reports a Conventional Commit prefix that appears at the start of a line after a
blank line **outside** a block, because Release Please turns that into a changelog entry too.
Indent such a line if you are quoting a commit message rather than writing an entry.

A pull request that makes one change needs no blocks at all. Use them when one pull request delivers
several things a reader would want to know about separately.

### Linking the issues a change resolves

Release Please already links each entry to its pull request and commit. It links an issue only from
an explicit footer: a final paragraph of the pull request body containing only lines such as
`Closes #192`. The entry then ends with `closes #192`. A `Closes #192` line anywhere else, such as
the top of the description, still closes the issue on GitHub but is not linked in the changelog.

The changelog renders every footer reference as "closes", so add a footer only for an issue the
change actually resolves. Do not add issues that are merely related, issues from the same milestone
that shipped elsewhere, or private reports. An untracked change simply has no issue link.
`npm run check:release-notes` lists the issues the entry will link and notes any closing reference
it will not link; these notes do not fail the build, because only the author can judge which issues
the change resolved.

### Reviewing the public notes

The versioned GitHub Release is the single canonical note set. Release Please writes it from the same
generated changelog section that ships in `CHANGELOG.md`; the Marketplace step only appends the
install link and VSIX checksum. Before merging a release pull request, review its `CHANGELOG.md`
diff:

- [ ] Entries are grouped under **Breaking changes**, **Added**, **Fixed**, **Performance**, and
      **Documentation**, and every entry describes what changed for someone using LedgerBoard.
- [ ] Each entry links its pull request. Issue links appear only for issues that change resolved,
      and each one opens a public issue in this repository.
- [ ] Web-only and extension-only changes are both present; one release describes both channels.
- [ ] No entry contains private reports, board content, credentials, local paths, internal
      hostnames, or workflow output.

To correct an entry, edit the merged source pull request's body to add the corrected commit message
between `BEGIN_COMMIT_OVERRIDE` and `END_COMMIT_OVERRIDE` lines (each alone on its line), then rerun
**Prepare release**. Release Please reads that override instead of the squash commit message. Do not
hand-edit the generated changelog. After publication, read the GitHub Release once to confirm it
matches the reviewed changelog.

## The `marketplace` environment

Publishing runs in the `marketplace` GitHub environment, which:

- holds `VSCE_PAT`, the only credential that can publish, scoped so no other workflow can read it;
- restricts deployments to `main`.

It does **not** require a separate environment approval. Dispatching **Prepare release** declares the
batch ready, and squash-merging the generated pull request after its required checks pass authorizes
publication. Publication must not share the Release Please concurrency group: a newer
preparation could otherwise strand a tagged version unpublished.

`marketplace-credential-health.yml` checks the credential monthly and opens an issue before it
expires.

## Marketplace continuity after repository transfer

A GitHub repository transfer and a Marketplace publisher migration are separate operations.
The repository is now `LedgerBoardApp/ledgerboard`; no separate canonical website is
established by this preparation. The source-controlled repository links now use the
destination while Marketplace publishing keeps its existing identity and protected policy.
The [Marketplace transfer runbook](marketplace-transfer.md) is the durable audit and checklist.

The installed extension remains
[`ricky-g.ledgerboard`](https://marketplace.visualstudio.com/items?itemName=ricky-g.ledgerboard).
Keep `publisher: ricky-g` and `name: ledgerboard`. Packaging tests assert these literal values
in source JSON, packaged JSON, and the VSIX installation manifest. Do not change command
identifiers, board format, version calculation, Release Please configuration, or existing tags.

### Verified repository-transfer baseline

Read-only inspection on **2026-12-08** established:

| Surface | Observed baseline |
| --- | --- |
| Source repository | `LedgerBoardApp/ledgerboard`, default branch `main` |
| Package identity | `ricky-g.ledgerboard`, version `0.10.0` |
| Package links | Repository `https://github.com/LedgerBoardApp/ledgerboard.git`; homepage `https://github.com/LedgerBoardApp/ledgerboard#readme`; bugs `https://github.com/LedgerBoardApp/ledgerboard/issues` |
| Public Marketplace | Existing publisher `ricky-g`, extension `ledgerboard`, latest version `0.10.0` |
| Environment | `marketplace`, custom deployment policy allowing only the **branch** `main`; no second environment approval |
| Publishing credential metadata | `VSCE_PAT` present in `marketplace`; absent from the repository secret list |
| Credential date variables | `VSCE_PAT_VALID_TO` and `VSCE_GLOBAL_PAT_RETIREMENT` present; values intentionally not recorded |
| Destination credential health | [Run 47965788596](https://github.com/LedgerBoardApp/ledgerboard/actions/runs/47965788596) succeeded, including publisher-access verification |
| Destination quality | [Run 47965784996](https://github.com/LedgerBoardApp/ledgerboard/actions/runs/47965784996) succeeded from `main` |

This is point-in-time evidence, not a standing authorization to publish. No secret value was
retrieved. The date variables are configuration, not proof of provider support or token scope.
Credential health proves publisher access at that run, not ownership recovery or a future
credential's validity.

Local and destination validation requirements, including the non-publishing package check
and credential-access check, are recorded in the linked runbook rather than copied here
as point-in-time command results.

### Publisher ownership, membership, and recovery

Before changing or replacing publishing authority, an authorized maintainer must sign in to
[Marketplace publisher management](https://marketplace.visualstudio.com/manage) and open the
**existing** `ricky-g` publisher. Confirm its owner account, membership roles, and the publishing
account's access to `ledgerboard`. GitHub organization membership does not grant publisher
membership. Verify multifactor authentication and account recovery methods, and test that a
backup authorized publisher administrator can sign in and manage membership. Keep account
identities and recovery material privately; record only the verification result and date publicly.
These account checks cannot be established by source-tree tests or the GitHub secret listing.

If publishing access is lost, recover the owner account or use an existing authorized publisher
administrator to restore membership. If neither can sign in, contact Marketplace support with
ownership evidence. Do not create a replacement publisher, remove the listing, or publish a
second extension as a recovery shortcut.

### Post-transfer checklist: complete before the first publish

- The destination repository resolves, and the original repository URL permanently redirects
  to it. Source package, issue-tracker, and homepage links use the destination. Preserve the
  publisher and extension name exactly.
- Inspect the destination `marketplace` environment and organization Actions policies. Recreate
  or re-scope the environment if necessary; allow only the **branch** `main`, not arbitrary tags,
  pull requests, or forks. Keep required checks and the manual release-pull-request merge decision.
  An environment name is not a workflow allowlist: protect changes to workflows and `main`.
- Re-scope or replace the credential only if the destination cutover requires it, using an account
  that still belongs to `ricky-g` and the least-privilege Marketplace publishing scope. Verify
  current requirements in
  the [VS Code publishing documentation](https://code.visualstudio.com/api/working-with-extensions/publishing-extension).
  Global Azure DevOps PATs are being retired; do not rely on the configured retirement-date
  variable. If PAT publication is no longer supported for the account, stop and separately
  configure supported authentication. Trusted Publishing requires a policy bound to the exact
  destination owner, repository, workflow, and environment; it does not require a new publisher.
- Set a replacement `VSCE_PAT` only in the destination `marketplace` environment through GitHub's
  secret UI or a secure standard-input flow. Update date variables from confirmed provider dates.
  Never print the token, put it in command arguments, retrieve it for an audit, or copy it to a
  repository or organization secret. Review and remove any broader-scope copies.
- Run `Marketplace Credential Health` on the destination's reviewed `main` and inspect its
  publisher-access result. Revoke the superseded credential after the replacement passes.
  Remove publishing authorization from any duplicate source repository or legacy Trusted
  Publishing policy. A skipped job does not prove destination access.
- Reauthorize the separate Release Please credential for the destination. Preserve manual
  preparation, the generated cumulative release pull request, version calculation, `v` tags,
  and required checks. Do not prepare or publish a version merely to test credentials.
- Run `npm run preflight`, `npm run vsix`, and `node --test test/packaging/vsix.test.js` on Node 22.
  The package dry run does not publish or change versions. Record results and destination
  credential-health run links before authorizing publication.
- After the first authorized destination release, inspect Marketplace source, support, and
  homepage links and confirm the new version appears under `ricky-g.ledgerboard`. Package
  metadata reaches Marketplace through publication, not through the GitHub transfer alone.

Unavailable destination policy, unverified ownership/recovery, unsupported authentication, or a
failed package gate blocks the first destination publish. This repository-link update changes no
credential, workflow, publisher, version, tag, release, or live listing. Marketplace metadata
changes only after an approved publication of the new package source.

### A future publisher change is a product migration

Marketplace publisher identifiers are immutable. Changing `publisher` would change the installed
extension ID and could split the update path. A future publisher change requires separate
approval, Marketplace-supported migration guidance, a deprecation/redirect plan, and a
compatibility decision covering existing installations and automation. VS Code does not
automatically migrate installed deprecated extensions. Preserve the original listing and update
path until that product migration is explicitly approved and verified.

## What is validated, and where

The `quality` check runs every test layer against the exact commit that lands on `main`. Ordinary
merges stop after the release workflow confirms that they are not a Release Please pull request. For
the release pull request merge, the workflow refuses to proceed until `quality`,
`dependency-security`, `secret-scan`, and `analyze` have all succeeded on that commit. The tag is then
asserted to point at that same commit, and the Pages build asserts it again together with the
package version before stamping the build identity.

Publication therefore does not repeat those suites. It runs `npm run test:packaging`, which builds
the VSIX through `vscode:prepublish` (privacy scan, type check, lint, production bundle), asserts the
contents of the package, and installs it into a clean extensions directory. That covers the artifact
itself, which is the one thing CI on a source tree cannot fully verify.

The release workflows are covered in pull requests to the following extent:

| Workflow | What pull requests cover | What remains release-only |
| --- | --- | --- |
| `pages.yml` | `unit-tests` checks promotion policy, identity, rollback, and mocked live revision polling; `webview-tests` runs the real artifact smoke CLI in a temporary directory. | The canonical origin and alias redirects, deployed revision propagation, upload, and `github-pages` environment. |
| `publish.yml` | The `packaging` job runs `npm run test:packaging`; tooling tests assert the artifact path, credential boundary, and publication wiring. | The protected Marketplace credential and its live version query, Marketplace publication, and attaching or marking the GitHub Release assets. |
| `release.yml` | Tooling tests cover merge identification, required-check policy, tag and package verification, release mutation wiring, channel fanout, and failure reporting. The required checks themselves run on pull requests. | The real GitHub merge identity and recorded `main` checks, Release Please mutation and tag, protected release token, and actual channel publication. |

The release-only operations are not simulated by a pull request: they require GitHub state,
protected credentials, or a live public origin. The local and mocked checks verify their decisions
and failure paths without publishing anything.

## When something fails

A preparation failure, a failure before tagging, and a failure after tagging need different recovery
paths.

If **Prepare release** fails, no release tag exists. Fix the reported cause and rerun the manual
workflow. If additional commits reached `main`, rerunning also refreshes the release pull request.

If a release commit reaches `main` without all required checks succeeding, the release workflow stops
before creating a tag and opens or updates `[Automation] Main validation failed`. The issue identifies
the associated pull request, merger, failed CI layers, and direct job links. Fix those failures through
a corrective pull request. If the administrator emergency bypass was used, record why it was
necessary and link the corrective pull request on that issue.

If tag creation, tag resolution, Marketplace publication, or Pages promotion fails, the workflow
opens or updates `[Automation] Release automation failed` with a per-stage result table and a link
to the run. A tagged version that never published leaves a channel behind this repository, and that
is not visible unless something reports it.

Every release run also writes a **Release channels** summary with one row per channel: the GitHub
Release and tag, the Visual Studio Marketplace, and the web app on Pages. Each row has its own
result and its own retry command. The channels are independent: a Marketplace failure does not
stop Pages, a Pages failure does not undo the Marketplace, and success in one never implies the
others shipped.

Retry only the channel that failed, against the **existing** tag, rather than cutting a new version.
For the Marketplace:

```powershell
gh workflow run publish.yml --ref main -f tag=v0.5.0
```

That path verifies the tag is annotated, has a GitHub Release, and matches `package.json`, then
publishes it. It is safe to rerun: if the Marketplace already has that version, the workflow reports
it and skips the duplicate.

For the web app:

```powershell
gh workflow run pages.yml --ref main -f release_tag=v0.5.0
```

That path verifies the GitHub Release is published and not a prerelease, rebuilds the tag's exact
commit, and repeats every deployment check. Redeploying the same tag is harmless.

`release.yml` also accepts a `tag` input when the tag itself needs repairing first, for example
when it was created as a lightweight tag. That path repairs the tag and then runs both channels;
both are safe to repeat for a channel that already succeeded.

## Checking what is actually live

The GitHub Release list, the Marketplace, and the web app can disagree, which is exactly the
failure worth catching. Compare them with:

```powershell
gh release list --limit 5
```

```powershell
$body = '{"filters":[{"criteria":[{"filterType":7,"value":"ricky-g.ledgerboard"}],"pageNumber":1,"pageSize":1}],"flags":1}'
Invoke-RestMethod -Uri 'https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery' `
  -Method Post -ContentType 'application/json' `
  -Headers @{Accept = 'application/json;api-version=7.2-preview.1'} -Body $body |
  ForEach-Object { $_.results[0].extensions[0].versions } | Select-Object -First 5 version, lastUpdated
```

A published release also carries its `.vsix` and `.vsix.sha256` as release assets. A GitHub Release
with no assets never reached the Marketplace. Gallery indexing lags publication by a few minutes, so
allow for that before treating a mismatch as a failure.

For the web app, run the same read-only checks the deployment uses. They report the channel,
version, and revision the canonical site and its service worker actually serve, and fail if they
differ from the expected tag:

```powershell
$tag = 'v0.12.0'
$sha = git rev-parse "refs/tags/$tag^{commit}"
node scripts/check-pages-live.js --url https://ledgerboard.app/ --expected-sha $sha
node scripts/check-pages-production.js --url https://ledgerboard.app/ --expected-sha $sha --release-tag $tag --require-canonical
```

Allow a few minutes after deployment for the GitHub Pages CDN before treating a mismatch as a
failure; `check-pages-live` already waits up to 90 seconds.
