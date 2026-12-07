# Releasing

LedgerBoard releases are manually prepared and then automated. A maintainer dispatches the
`Prepare release` workflow when a batch is ready. Release Please creates a release pull request and
the maintainer merges it through the repository's normal pull-request bypass after required checks
pass. That merge is the decision to ship; everything after it is unattended.

## The path from merge to Marketplace

```text
merge a feature pull request
  -> CI validates the merge commit on main
  -> no release preparation runs

Actions -> Prepare release -> Run workflow
  -> Release Please creates or updates one cumulative release pull request

required checks complete
  -> maintainer selects Bypass rules and merge
  -> maintainer confirms a squash merge
  -> CI validates that merge commit
  -> Release Please creates the tag and the GitHub Release
  -> the tag is verified against the merge commit
  -> the VSIX is built, verified, published, and attached to the release
```

Three workflows own this:

| Workflow | Trigger | Responsibility |
| --- | --- | --- |
| `Prepare release` (`prepare-release.yml`) | manual dispatch | Create or update the cumulative release pull request for maintainer review. |
| `Release` (`release.yml`) | push to `main`, or manual recovery with a tag | Ignore ordinary merges. For a verified release pull request merge, confirm the required checks, create and verify the tag, then call the publishing workflow. |
| `Publish to Visual Studio Marketplace` (`publish.yml`) | called by `Release`, or dispatched manually with a tag | Build and verify the VSIX, publish it, attach it to the GitHub Release. |

## Manual preparation creates one release pull request

Release Please creates a **single** release pull request that covers every releasable commit since
the last release. It does not open one per feature, and ordinary feature merges do not create or
update it.

This means release velocity and release cadence are independent:

- Merge as many feature pull requests as needed.
- When the batch is ready, open **Actions**, choose **Prepare release**, and select **Run workflow**.
- Release Please calculates the version and changelog in the generated pull request.
- Wait for its required checks to pass, select **Bypass rules and merge**, choose the squash method,
  and confirm the merge. The bypass is needed because a pull request author cannot satisfy the
  repository's independent-approval rule.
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

## The `marketplace` environment

Publishing runs in the `marketplace` GitHub environment, which:

- holds `VSCE_PAT`, the only credential that can publish, scoped so no other workflow can read it;
- restricts deployments to `main`.

It does **not** require a separate environment approval. Dispatching **Prepare release** declares the
batch ready, and manually bypass-merging the generated pull request after its required checks pass
authorizes publication. Publication must not share the Release Please concurrency group: a newer
preparation could otherwise strand a tagged version unpublished.

`marketplace-credential-health.yml` checks the credential monthly and opens an issue before it
expires.

## Repository transfer without a Marketplace migration

The destination source repository is `LedgerBoardApp/ledgerboard` and the planned canonical website
is `https://ledgerboard.app`. These are transfer targets, not evidence of live availability;
confirm the repository and website resolve before the first destination release. The Marketplace listing remains
[`ricky-g.ledgerboard`](https://marketplace.visualstudio.com/items?itemName=ricky-g.ledgerboard):
`package.json` must keep `publisher: ricky-g` and `name: ledgerboard`. Packaging tests assert these
literal values in both the packaged JSON and the VSIX installation manifest, along with the
destination repository, issue tracker, and website links. No command identifiers, board format,
version, release configuration, or existing tags change for the transfer.

Publishing and credential-health jobs accept only `LedgerBoardApp/ledgerboard` on `main`.
Merging this preparation intentionally disables those jobs under the old owner; coordinate the
merge with the transfer and do not prepare another source-owner release in between. Repository
links in the Marketplace update when the next protected release publishes the new package metadata.
Inspect the listing afterward; changing GitHub ownership alone does not refresh Marketplace metadata.

### Publisher ownership and recovery

Before transferring the repository, a maintainer must sign in to
[Marketplace publisher management](https://marketplace.visualstudio.com/manage) and open the
**existing** `ricky-g` publisher. Confirm its owner account, the accounts and roles in publisher
membership, and which publishing account can manage `ledgerboard`. Keep an authorized owner and
a tested recovery path: verify account recovery methods and multifactor authentication, and confirm
that a backup authorized administrator can sign in and manage membership. Store account identities
and recovery material privately, never in repository files, issues, or workflow output. Record only
the verification result and date publicly. GitHub organization membership does not grant publisher
membership, and a successful credential check does not prove owner-account recovery.

If the publishing account loses access, recover the owner account or use an existing authorized
publisher administrator to restore membership. If neither can sign in, contact Marketplace support
with ownership evidence. Do not create a replacement publisher, remove the listing, or publish a
second extension as a recovery shortcut.

### Destination environment and credential gate

After the transfer, review the destination repository's Actions and organization policies before
enabling publication:

- Confirm `marketplace` exists with a custom **branch** deployment policy allowing only `main`
  (not a tag policy), and that no other branch, pull request, or fork can deploy to it. Keep
  required checks and the release-pull-request merge decision; the environment has no second
  approval by design.
- Rotate the publishing credential under an account that still belongs to `ricky-g`. Use the
  least-privilege Marketplace publishing scope and shortest supported lifetime. Verify the
  current authentication requirements in the
  [VS Code publishing documentation](https://code.visualstudio.com/api/working-with-extensions/publishing-extension).
  Global Azure DevOps PATs are being retired; do not assume an environment retirement-date variable
  proves a token remains supported. If PAT publication is no longer supported for the account,
  stop and separately configure supported authentication before releasing. Trusted Publishing
  requires a policy bound to the exact destination owner, repository, workflow, and environment;
  it does not require changing the extension publisher.
- Set the replacement `VSCE_PAT` **only** in the destination `marketplace` environment through
  GitHub's secret UI or a secure standard-input flow. Update `VSCE_PAT_VALID_TO` and
  `VSCE_GLOBAL_PAT_RETIREMENT` from confirmed provider dates. Never copy the token to a repository
  or organization secret, print it, include it in command arguments, or retrieve it locally for
  an audit.
- Review secret metadata and deployment rules without reading secret values. Remove any
  repository/organization copy of the publishing credential and revoke the superseded credential
  after the replacement passes verification. If a duplicate source repository or legacy Trusted
  Publishing policy remains, remove its publishing authorization. An environment name alone
  is not a workflow allowlist: protect changes to workflows and `main`.
- Reauthorize the separate Release Please credential for the destination repository and confirm
  its least-privilege repository access. Preserve manual preparation, the generated cumulative
  release pull request, version calculation, `v` tags, and required merge checks. Do not dispatch
  preparation or publish a version merely to test credentials.

Run the non-publishing gate against the destination's reviewed `main`:

```powershell
gh workflow run publish.yml --repo LedgerBoardApp/ledgerboard --ref main -f dry_run=true
gh workflow run marketplace-credential-health.yml --repo LedgerBoardApp/ledgerboard --ref main
```

The publish dry run needs no tag. It verifies the literal extension identity, checks
`vsce verify-pat ricky-g` inside the protected environment, and builds and tests the VSIX.
It never publishes, changes a version or tag, attaches release assets, or edits release notes.
Confirm both workflow runs succeed; a skipped job is **not** successful destination verification.
Local validation is `npm run preflight`, `npm run vsix`, then
`node --test test/packaging/vsix.test.js`, using Node 22. Record run links and non-secret results
before dispatching the first destination release. After that release, inspect Marketplace source,
support, and homepage links and confirm the new version appears under `ricky-g.ledgerboard`.

Publisher ownership, recovery, destination deployment policy, and live credential access require
maintainer/provider verification; source-tree tests cannot establish them. An unavailable
destination repository or unverified credential blocks the first publish, not permission to claim
the transfer is complete.

### A future publisher change is a product migration

A publisher identifier is immutable in Marketplace; changing `publisher` in this repository would
change the installed extension ID and could split updates across listings. Any future publisher
change needs separate approval, Marketplace-supported migration guidance, a deprecation/redirect
plan, and a compatibility decision covering existing installations and automation. VS Code does
not automatically migrate installed deprecated extensions. Preserve the original listing and
update path until that product migration is explicitly approved and verified.

## What is validated, and where

The `quality` check runs every test layer against the exact commit that lands on `main`. Ordinary
merges stop after the release workflow confirms that they are not a Release Please pull request. For
the release pull request merge, the workflow refuses to proceed until `quality`,
`dependency-security`, `secret-scan`, and `analyze` have all succeeded on that commit. The tag is then
asserted to point at that same commit.

Publication therefore does not repeat those suites. It runs `npm run test:packaging`, which builds
the VSIX through `vscode:prepublish` (privacy scan, type check, lint, production bundle), asserts the
contents of the package, and installs it into a clean extensions directory. That covers the artifact
itself, which is the one thing CI on a source tree cannot fully verify.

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

If tag creation, tag resolution, or Marketplace publication fails, the workflow opens or
updates `[Automation] Release automation failed` with a per-stage result table and a link to the run.
A tagged version that never published leaves the Marketplace behind this repository, and that is not
visible unless something reports it.

For a tagged-release failure, fix the cause and then publish the **existing** tag rather than cutting
a new version:

```powershell
gh workflow run publish.yml --ref main -f tag=v0.5.0
```

That path verifies the tag is annotated, has a GitHub Release, and matches `package.json`, then
publishes it. It is safe to rerun: if the Marketplace already has that version, the workflow reports
it and skips the duplicate.

`release.yml` also accepts a `tag` input for the same purpose when the tag itself needs repairing
first, for example when it was created as a lightweight tag.

## Checking what is actually live

The GitHub Release list and the Marketplace can disagree, which is exactly the failure worth
catching. Compare them with:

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
