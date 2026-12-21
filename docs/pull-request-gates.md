# Pull Request Quality and Security Gates

Every pull request to `main` runs the validation workflows below. The names are stable, but they do
not all configure branch protection: `CI / quality` is the aggregate status check selected in the
`main` branch rule, while CodeQL is enforced separately through the ruleset's code-scanning
protection. The dependency and secret workflows provide independent security evidence.

| Validation check | Purpose | GitHub enforcement |
| --- | --- | --- |
| `CI / quality` | Aggregates every CI layer: static checks, unit and tooling tests with coverage thresholds, webview tests, Extension Host integration tests, performance budgets, and packaging | This is the only required status context. Any layer that does not succeed blocks the pull request. |
| `Dependency review / dependency-review` | Newly introduced dependency advisories | The workflow reports high and critical advisories as failures, subject to documented exceptions; it is not a required status context. |
| `Dependency security / dependency-security` | Resolved lockfile integrity and `npm audit` | The workflow fails on unaccepted high or critical findings. It is not a required status context, but the release workflow independently requires it to succeed on `main`. |
| `Secret scan / secret-scan` | Gitleaks scan of the pull request history | The workflow fails on every detected secret and is not a required status context. The release workflow independently requires it to succeed on `main`. Revoke credentials before removing them from source. |
| `CodeQL / analyze` | GitHub CodeQL JavaScript and TypeScript analysis | A separate GitHub code-scanning rule blocks merge on CodeQL errors and high-or-higher security alerts; `analyze` is not a required status context. |

`quality` is the only CI entry in the branch rule. It depends on every test layer, so adding a layer
means adding a job and listing it under the `quality` job's `needs:`, and branch protection never has
to change. Never rename `quality`: the release workflow waits on that exact name before preparing a
release.

The layers behind `quality` each report as their own check, so a red build names what broke:

| CI job | Runs |
| --- | --- |
| `static-checks` | Privacy scan, type check, lint, dependency audit |
| `unit-tests` | Unit and tooling suites under the coverage ratchet |
| `webview-tests` | Playwright specs against the real webview assets |
| `integration-tests` | The VS Code Extension Host suite |
| `performance` | Board operation budgets |
| `packaging` | VSIX build plus the packaging assertions, and uploads the VSIX artifact |

Dependabot keeps npm dependencies under weekly review and GitHub Actions under monthly review. Dependency Review complements that scheduled maintenance by rejecting risky dependency changes before merge.

Testing expectations for a change are in [the testing standard](testing.md). Every pull request is
expected to add or update a test at the layer that owns the behavior it changed. What happens to a
change after it merges is in [the release process](releasing.md).

## Local preflight

Use Node 22 LTS. One command runs everything CI runs:

```powershell
npm ci
npm run preflight
```

`preflight` runs the static checks, then the coverage, performance, webview, integration, and
packaging layers in order. To run a single layer while iterating:

```powershell
npm run static             # privacy scan, type check, lint, dependency audit
npm run test:unit          # domain model and analytics
npm run test:tooling       # repository automation guards
npm run test:coverage      # unit + tooling under the coverage ratchet
npm run test:webview       # Playwright specs
npm run test:integration   # VS Code Extension Host
npm run test:packaging     # builds and verifies the VSIX
npm run test:performance   # board operation budgets
```

The Gitleaks and CodeQL checks run in GitHub Actions because they inspect the pull request
commit range and publish results to GitHub Security. The secret workflow installs the pinned
Gitleaks CLI, verifies its release checksum, and scans the exact pull-request or push range
without an organization-license secret. Contributors with the Gitleaks CLI can run the same
shape locally with `gitleaks git --log-opts="origin/main..HEAD" --redact=100 .`. Dependency
Review compares the pull request dependency graph with its base branch, and
`npm run audit:dependencies` applies the same production audit and limited exception policy
as the dependency security gate.

## Failure response

- **A CI layer failed:** open the job named in the `quality` summary table. Each layer runs
  independently, so the failing job is the one to read. Reproduce it with the matching local command
  above, fix the cause, and push an update. Do not weaken the test to get past it.
- **Webview failure:** the `playwright-report` artifact on the run contains the trace, screenshot,
  and video for the first retry. Download it rather than guessing from the log.
- **Coverage threshold failure:** add the missing test. Lowering a threshold in
  `scripts/coverage-policy.json` requires an explicit justification in the pull request.
- **Dependency finding:** update, replace, or remove the affected dependency. If upstream has no compatible fix, add an explicit exception with an owner, expiration date, and tracked remediation in [the dependency security exception register](dependency-security-exceptions.md). New, expired, or production findings remain blocking.
- **Secret finding:** immediately revoke or rotate the exposed credential, remove it from the source and generated artifacts, and assess whether history rewriting is necessary. Removing a secret alone does not make it safe.
- **CodeQL finding:** correct the vulnerability or suppress it only when the result is proven to be a false positive and the suppression explains why. Review the code-scanning alert in GitHub Security.

## `main` merge rule

The active `Main PR quality and security` repository ruleset protects `main`. Audit its current configuration with:

```powershell
gh api repos/LedgerBoardApp/ledgerboard/rulesets/19599753
```

Repository administrators must keep this ruleset active with:

- required pull requests and the current branch requirement;
- the required `CI / quality` aggregate check and CodeQL merge protection. In the ruleset, the
  required check is the context `quality` from the GitHub Actions app; pull requests display it as
  `CI / quality`. A required context of `CI / quality` matches no check and blocks every merge;
- no required approving review, because the repository has one maintainer and an author cannot
  approve their own pull request; the required checks, CodeQL protection and resolved conversations
  are the merge gate;
- resolved review conversations;
- direct pushes, force pushes, and branch deletion blocked for normal contributors;
- GitHub code-scanning merge protection enabled for CodeQL, blocking errors and high or critical security alerts;
- an administrator emergency bypass in pull-request-only mode.

The current policy deliberately does not require code-owner approval. An emergency bypass is not a
routine merge path. It is reserved for urgent recovery, such as reverting a broken deployment when the
normal checks cannot complete.

Every routine merge, including the generated release pull request, goes through the normal gate: once
every required check succeeds, the pull request is squash-merged without the bypass. Merging the
release pull request remains the maintainer's decision to ship.

If a pull request reaches `main` without a successful `quality` check, the release gate stops before it
creates a tag and opens or updates `[Automation] Main validation failed`. That issue links the merged
pull request and each failed check. The administrator who used the bypass must complete its recovery
record:

1. Document why the normal merge path could not be used.
2. Link the corrective pull request.
3. Confirm every required check passes on the corrective merge.

Do not use the bypass to avoid waiting for checks or to merge a known product or test failure. Direct
push bypass remains disabled so every emergency change still has a reviewable pull request.

## Landing a batch of pull requests

An agent can land a batch with the `land-pr-batch` skill in `.github/skills/land-pr-batch/SKILL.md`.
Ask it to land the pull requests by number. It reviews each one, lands them one at a time in
dependency order through the normal gate with `gh pr merge --squash --auto --match-head-commit`, and
never uses a bypass.

The skill uses `scripts/pr-batch.js` for the two decisions that must not depend on an agent's
judgement:

```powershell
node scripts/pr-batch.js plan 203 204 205     # can these land unattended, and in what order?
node scripts/pr-batch.js verify 203 204 205   # did every change reach main, and does main pass?
```

`plan` blocks the following unless the maintainer explicitly allows them:

- fork pull requests;
- drafts;
- authors without write access;
- pull requests based on a branch outside the batch;
- changes to sensitive paths: workflows, agent instructions and skills, dependency manifests,
  release configuration, coverage and audit policy, and this tooling.

`verify` reads GitHub records and confirms that each pull request:

- merged into `main`;
- has its merge commit on `main`;
- passed `quality` on the head it merged.

It then confirms that every push workflow on the current `main` commit succeeded. It exits non-zero
until all of that is true.

A merged label alone is not evidence. A stacked pull request merged into its parent's branch after the
parent landed shows as merged, but its change never reaches `main`. `verify` reports that case as a
failure.

Both commands print only numbers, commit SHAs, fixed status words and links. They never print pull
request text, because anyone can write that text in a public repository. That makes their reports
safe to publish as evidence.

### Implementing a sequence of issues

Use [issue-train](../.github/skills/issue-train/SKILL.md) when the maintainer supplies GitHub
issues to implement, not just open pull requests to land. Invoke
`/issue-train <issue-number> <issue-number> ...` to keep the parent as coordinator and give each
issue one child session and one ready PR. The parent reviews and normally merges each PR, then
runs `verify <pr> --pull-requests-only` before starting the next issue. It uses `land-pr-batch` for
the same merge guardrails and writes aggregate GitHub evidence after the last issue. It preserves
the supplied order and does not parallelize issues.

## Credential isolation

PR workflows use the `pull_request` event, read-only permissions, and `persist-credentials: false` wherever repository contents are checked out. They never use `pull_request_target`, the protected `marketplace` environment, or `VSCE_PAT`. The CodeQL workflow receives the narrowly scoped `security-events: write` permission required to upload code-scanning results. Marketplace credentials remain available only to the release-driven publishing workflow, which reads them through the `marketplace` environment. That environment restricts deployments to `main`, and [the release process](releasing.md) explains why manually merging the generated release pull request, rather than a second environment approval, is the decision to ship.

Every GitHub Action is pinned to a full commit SHA with its version in a trailing comment, so an
upstream tag move cannot change what runs against this repository. Each CI job declares a timeout,
and a push to `main` is never cancelled by a newer run because the release gate reads the check
results recorded for that exact commit. `test/tooling/ci-workflow.test.js` enforces all of this, so
a regression fails a test instead of quietly weakening the pipeline.
