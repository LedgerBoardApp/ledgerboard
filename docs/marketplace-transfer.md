# Marketplace transfer continuity runbook

Audit date: 2026-12-07

This runbook covers the preparation work for moving the repository from
`Ricky-G/ledgerboard` to `LedgerBoardApp/ledgerboard`. A GitHub repository transfer does
not transfer or rename a Visual Studio Marketplace publisher. This document does not
authorize a transfer, credential rotation, release, or Marketplace publication.

The domain `ledgerboard.app` has been purchased and is the planned canonical website.
Registration does not establish live DNS, HTTPS, deployment, or link availability.
Keep source package links unchanged until the separately authorized cutover and verify
the website before linking the Marketplace listing to it.

## Non-negotiable identity

Keep `publisher: ricky-g` and `name: ledgerboard`. Together they form the installed
extension identifier `ricky-g.ledgerboard`.

Do not create or rename a Marketplace publisher. Do not rename the manifest, installed
ID, extension commands, board format, versioning contract, tags, or release package as
part of repository transfer preparation. A future publisher change is a separate product
migration requiring an approved deprecation, redirect, and installed-user compatibility
plan.

## Evidence boundaries

- **Verified from source** means the assertion is represented by committed repository
  files and can be protected by tests.
- **Verified live** is a read-only point-in-time observation from GitHub or the public
  Marketplace. It is not durable source-controlled policy and can change after the audit.
- **Owner-only** depends on account membership, recovery, token scope, or hosted policy
  that the source repository cannot prove.

Secret and credential values are out of scope. The runbook records only setting names,
access requirements, and commands that avoid printing values.

## Verified pre-transfer baseline

### Extension and package

| Setting | Baseline | Evidence |
| --- | --- | --- |
| Publisher | `ricky-g` | `package.json` `publisher` |
| Manifest/package name | `ledgerboard` | `package.json` `name` |
| Installed ID | `ricky-g.ledgerboard` | Publisher plus name; Extension Host tests use the literal ID |
| Display name | `LedgerBoard` | `package.json` |
| Current package version | `0.10.0` | `package.json`, `package-lock.json`, and `.release-please-manifest.json` |
| VS Code engine | `^1.103.0` | `package.json` |
| Extension kind | `workspace` | `package.json` |
| Runtime dependencies | none | `package.json` |
| Packaging tool | `@vscode/vsce` 4.1.1 | `package.json` |
| Node version | 22 | `.nvmrc` |

The Marketplace public record was verified as a public listing with publisher
`ricky-g`, extension name `ledgerboard`, and latest version `0.10.0`. GitHub Release
`v0.10.0`, the package version, the Release Please manifest, and the Marketplace version
were aligned. The release has `ledgerboard-0.10.0.vsix` and its `.sha256` asset. The
latest pre-transfer Release run, including the reusable publish job, and the latest
Marketplace credential-health run completed successfully.
The verified runs are [Release 47710315228](https://github.com/Ricky-G/ledgerboard/actions/runs/47710315228)
and [credential health 47709383897](https://github.com/Ricky-G/ledgerboard/actions/runs/47709383897).

`vscode:prepublish` runs the production package script, which rebuilds the webview,
privacy-scans, type-checks, lints, and bundles the extension. `npm run vsix` uses
`vsce package --no-dependencies`; `npm run test:packaging` builds through the
`pretest:packaging` hook and verifies the archive. `.vscodeignore` excludes source,
tests, scripts, docs, workflows, coverage, reports, and `.vsix` files from the package.
The packaging suite now opens the generated VSIX and asserts that its package JSON and
VSIX installation manifest still declare `ricky-g.ledgerboard`.

### Release Please and publication

The pre-transfer flow is:

1. `Prepare release` is manually dispatched. It uses repository secret
   `RELEASE_PLEASE_TOKEN` and creates or updates one cumulative Release Please pull
   request; it does not create a GitHub Release.
2. The generated pull request passes the standard `main` policy and is manually squash
   merged through the documented pull-request-only bypass.
3. A `main` push identifies only a verified Release Please merge by its associated
   pull request, exact component branch, `autorelease: pending` label, and release
   title.
4. `release.yml` waits for the same-commit checks named `quality`,
   `dependency-security`, `secret-scan`, and `analyze`. It does not rerun those suites.
5. Release Please creates the tagged release using `RELEASE_PLEASE_TOKEN`. Resolution
   requires an annotated `vX.Y.Z` tag, an existing GitHub Release, a tag that points
   to the validated merge commit, and a `package.json` version matching the tag.
6. The reusable publish job receives `secrets: inherit`, runs in the `marketplace`
   environment, checks out the tag, and runs `npm run test:packaging`. It creates one
   VSIX and SHA-256 file and queries the Marketplace for an existing version.
7. If the version is absent, the workflow publishes from the source manifest's
   existing publisher/name; if it already exists, publication is skipped.
8. The workflow attaches or verifies the VSIX and checksum on the GitHub Release and
   records the Marketplace result.

The publish workflow currently verifies that `VSCE_PAT` is present; Marketplace
credential access is exercised separately by the credential-health workflow's
`npx vsce verify-pat ricky-g`. There is no transfer dry-run input in `publish.yml`.
Use `npm run vsix` or `npm run test:packaging` for a non-publishing artifact check and
the credential-health workflow for destination credential access. Do not dispatch a
publication workflow merely as a dry run.

### GitHub settings and secret names

| Scope | Name | Verified pre-transfer use |
| --- | --- | --- |
| Repository Actions secret | `RELEASE_PLEASE_TOKEN` | Trusted `Prepare release` and `Release` workflows |
| `marketplace` environment secret | `VSCE_PAT` | Publish and Marketplace credential-health workflows |
| `marketplace` environment variable | `VSCE_PAT_VALID_TO` | Credential-health expiry calculation |
| `marketplace` environment variable | `VSCE_GLOBAL_PAT_RETIREMENT` | Credential-health retirement calculation |

The live `marketplace` environment has a custom deployment-branch policy containing
only the branch `main`. It has no configured wait timer and no required reviewer rule.
No repository-level secret named `VSCE_PAT` is present.

Repository Actions settings currently allow all actions, do not enforce action SHA
pinning at the repository-setting layer, use read-only default `GITHUB_TOKEN`
permissions, and do not allow Actions to approve pull requests. Repository workflows
still pin external actions to full commit SHAs, request explicit per-job permissions,
and disallow `pull_request_target`; tooling tests protect those source-controlled
constraints.

`RELEASE_PLEASE_TOKEN` is a repository Actions secret, not an environment secret. Its
issuing principal and permissions are owner-only. The documented requirement is a
dedicated GitHub App token or fine-grained token limited to destination repository
contents and pull-request write access, with the ability to trigger workflows.

### Main branch protection

The active repository ruleset `Main PR quality and security` targets
`refs/heads/main` and contains:

- required pull requests with one approving review;
- stale-review dismissal, last-push approval, resolved review conversations, and
  the configured extra approval for unattributed changes;
- `require_code_owner_review: false`;
- an up-to-date branch and required status check `CI / quality`;
- CodeQL merge protection for errors and high-or-higher security alerts;
- blocked normal branch deletion and force pushes; and
- a repository-administrator bypass in pull-request-only mode.

Allowed merge methods are merge, squash, and rebase. Release pull requests use the
documented squash method.

**Policy discrepancy requiring an owner decision:** `docs/pull-request-gates.md`
describes five required checks, while the verified live repository ruleset contains
only `CI / quality` as a required status check. The CodeQL rule separately blocks
selected alerts. The release workflow independently waits for `quality`,
`dependency-security`, `secret-scan`, and `analyze` on a push. Before the first
destination release, either recreate the verified live baseline exactly and correct
the documentation, or explicitly configure the additional intended checks at the
destination. Do not silently assume the written policy and live ruleset are equivalent.

### Repository and Marketplace links

| Location | Pre-transfer value or role | Post-transfer action |
| --- | --- | --- |
| `package.json` `repository.url` | `https://github.com/Ricky-G/ledgerboard.git` | Change only in the authorized transfer change to `https://github.com/LedgerBoardApp/ledgerboard.git`. |
| `package.json` `homepage` | `https://github.com/Ricky-G/ledgerboard#readme` | The planned target is `https://ledgerboard.app`; verify live availability before changing the link in the authorized cutover. |
| `package.json` `bugs.url` | `https://github.com/Ricky-G/ledgerboard/issues` | Change to `https://github.com/LedgerBoardApp/ledgerboard/issues`. |
| `SUPPORT.md` | Old-owner Issues and Discussions links | Update to destination repository links. |
| `.github/ISSUE_TEMPLATE/config.yml` | Old-owner Discussions and security-advisory links | Update to destination repository links. |
| `docs/pull-request-gates.md` | Old-owner ruleset audit command | Update the owner and verify the destination ruleset ID. |
| `.github/CODEOWNERS` | `@Ricky-G` | Replace only with the explicitly approved destination owner/team. |
| `CHANGELOG.md` | Generated historical old-owner URLs | Preserve released history; do not rewrite generated changelog entries for the move. |
| Test fixtures | Old-owner contextual fixture values | Update only when an assertion should model the destination; fixture URLs do not control installation identity. |
| GitHub repository Website | Marketplace URL for `ricky-g.ledgerboard` | Preserve during preparation; change to the planned website only after its deployment is verified and the cutover is authorized. |

The public Marketplace record currently exposes repository, source, learn, and support
links to `Ricky-G/ledgerboard`, consistent with the pre-transfer package. Updating the
package metadata does not change the listing until an approved VSIX is later published.

The destination repository URL and purchased website domain are planned targets.
Neither establishes that the destination repository, website deployment, or links are
live and launch-ready. Verify them separately before the cutover.

## Owner-only checks

Before relying on the publisher or transferring control, an authorized owner must verify
and record the result without adding account details or credentials to the repository:

- Confirm that the account's authentication method remains supported under the current
  [VS Code publishing requirements](https://code.visualstudio.com/api/working-with-extensions/publishing-extension).
  Global PAT retirement makes the configured retirement date insufficient evidence.
  If a supported replacement such as Trusted Publishing is required, authorize it
  separately and bind its policy to the exact destination repository, workflow, and
  environment without changing the extension publisher.
- The account that supplies `VSCE_PAT` still owns or is a member of the existing
  `ricky-g` publisher and can manage and publish `ledgerboard`.
- The publisher has working recovery, multifactor authentication, and a backup
  authorized administrator. A successful PAT check is not proof of account recovery.
- `VSCE_PAT` has the publishing scope required for `ricky-g.ledgerboard`, is issued by
  the intended account, and remains valid.
- `VSCE_PAT_VALID_TO` and `VSCE_GLOBAL_PAT_RETIREMENT` contain owner-maintained dates
  from the credential provider. Their values must remain outside this public runbook.
- The principal represented by `RELEASE_PLEASE_TOKEN` is approved for the destination,
  limited to that repository, and has the documented contents/pull-request write
  access and workflow-trigger capability.
- Destination-organization policy permits the pinned actions, Releases, tags,
  environments, required workflow triggers, and the `main` deployment branch.
- The destination owner/team and administrator bypass actor are known.

## Post-transfer reconfiguration

### 1. Preserve identity and stop publication

- Keep `publisher: ricky-g`, `name: ledgerboard`, `ricky-g.ledgerboard`, and all public
  command identifiers unchanged.
- Do not create, migrate, or rename a Marketplace publisher.
- Do not rotate, print, or copy credentials as part of a repository-only transfer.
  If transfer policy invalidates access, handle replacement through a separately
  reviewed credential operation.
- Do not publish only to test the move.

### 2. Verify the destination repository

After `LedgerBoardApp/ledgerboard` exists:

- confirm `main` is still the default branch;
- confirm issues, Discussions, security advisories, Actions, Releases, tags, rulesets,
  and the repository Website are enabled as intended;
- recreate or verify the main ruleset using the source baseline and resolve the live
  required-check discrepancy;
- verify the owner/team and pull-request-only administrator bypass mapping; and
- confirm destination Actions policy permits the pinned workflows without broadening
  `GITHUB_TOKEN` permissions.

### 3. Recreate and verify the credential boundary

- Create or verify environment `marketplace`.
- Permit only the custom deployment branch `main`; do not permit arbitrary tags,
  pull requests, or forks.
- Preserve the source environment's zero wait timer and no required reviewer rule
  unless an explicitly approved destination policy changes that behavior.
- Add or verify environment secret `VSCE_PAT` only at the destination environment.
- Add or verify environment variables `VSCE_PAT_VALID_TO` and
  `VSCE_GLOBAL_PAT_RETIREMENT` without recording their values.
- Add or verify repository Actions secret `RELEASE_PLEASE_TOKEN` with the documented
  destination-repository access.
- Remove or disable obsolete source-repository publishing authorization only after the
  destination is verified and the credential owner approves the cutover.

Do not assume environments, secrets, variables, review rules, branch policies, or
organization Actions policy survive a transfer.

### 4. Update repository metadata only

In the separately authorized transfer change, update the source-controlled repository
links listed above and the destination CODEOWNERS mapping. Keep the publisher, name,
installed ID, Marketplace URL, existing version flow, Release Please configuration,
historical changelog, and release/tag history unchanged. Marketplace listing metadata
changes take effect only with the next approved publication.

### 5. Validate before the first destination release

Use Node 22 and run:

```powershell
npm ci
npm run test:tooling
npm run vsix
node --test test\packaging\vsix.test.js
npm run preflight
```

The package and packaging test must prove the produced VSIX still declares
`ricky-g.ledgerboard`; `npm run preflight` covers the complete local gate.

Inspect destination configuration by name, not secret value:

```powershell
$repo = 'LedgerBoardApp/ledgerboard'
gh api "repos/$repo/environments/marketplace" --jq '{name,protection_rules,deployment_branch_policy,wait_timer}'
gh api "repos/$repo/environments/marketplace/deployment-branch-policies" --jq '.branch_policies | map({name,type})'
gh api "repos/$repo/environments/marketplace/secrets?per_page=100" --jq '.secrets | map({name})'
gh api "repos/$repo/environments/marketplace/variables?per_page=100" --jq '.variables | map({name})'
gh api "repos/$repo/actions/secrets?per_page=100" --jq '.secrets | map({name})'
gh api "repos/$repo/rules/branches/main"
gh workflow run marketplace-credential-health.yml --repo $repo --ref main
```

Wait for credential health to succeed. It verifies Marketplace publisher access through
the reviewed environment without printing `VSCE_PAT`. Then query the public Marketplace
record to confirm the publisher, extension name, current version, and links. Public
listing access is not proof of account ownership or recovery.

### 6. First authorized release

- Use the normal `Prepare release` flow only for an approved releasable commit set.
- Require the destination merge and release checks to succeed on the same commit.
- Confirm the annotated tag matches the package version and validated merge commit.
- Confirm the environment deployment came from `main`.
- Confirm the new GitHub Release asset and Marketplace version remain under
  `ricky-g.ledgerboard`.
- Repair a failed tagged release by publishing the existing tag, not by creating a
  new version.

## Stop conditions

Stop before the first destination publication if:

- source or packaged `publisher` or `name` no longer forms `ricky-g.ledgerboard`;
- the public listing cannot be found as `ricky-g.ledgerboard`;
- `VSCE_PAT`, either date variable, or `RELEASE_PLEASE_TOKEN` is missing from its
  intended destination scope;
- the marketplace environment permits a ref other than the explicit `main` policy;
- a pull request, fork, or unrelated workflow can reach `VSCE_PAT`;
- publisher membership, ownership, or recovery is not owner-confirmed;
- the main ruleset and documented required-check policy remain unresolved;
- tag, package version, merge commit, or required checks do not match; or
- a proposed change would create or rename the publisher instead of moving only
  repository ownership.

## Preparation validation limitations

The preparation was checked using Node 22. The identity assertion was exercised against
the existing public `0.10.0` VSIX, not a freshly built artifact. Temporarily changing the
source publisher made the assertion fail, and restoring `ricky-g` passed.

| Command | Preparation result |
| --- | --- |
| `node --test --test-reporter=spec test\tooling\marketplace-transfer.test.js` | Four passed. |
| `node --test --test-reporter=spec test\packaging\vsix.test.js test\tooling\marketplace-transfer.test.js test\tooling\release-workflow.test.js test\tooling\ci-workflow.test.js` | 42 passed; one optional install check skipped because no VS Code CLI was configured. The archive was the existing public `0.10.0` VSIX. |
| `node scripts\run-coverage.mjs` | 240 unit/tooling tests passed, exit code 0. Reported lines 97.20%, branches 93.47%, functions 98.32%; branch/function totals were below configured thresholds. Thresholds were not lowered. |
| `node scripts\privacy-scan.js`; `git diff --check` | Passed. |

`npm ci` could not restore the locked `marked@18.4.0` tarball (HTTP 404).
A public-registry retry failed TLS negotiation, and an offline retry had no cached
tarball. Consequently `npm run preflight`, `npm run vsix`, and a fresh
`node --test test\packaging\vsix.test.js` remain blocked by missing build dependencies.
An existing-artifact check does not replace the fresh package gate or prove destination
credential access. The optional install smoke check also requires a configured VS Code CLI.
