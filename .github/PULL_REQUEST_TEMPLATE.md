<!--
The title must be a Conventional Commit: squash merging uses it as the commit
title, and Release Please reads that commit to decide the next version.

  feat:  a user-facing capability          -> minor release
  fix:   a user-visible defect correction  -> patch release
  feat!: or a BREAKING CHANGE: footer      -> major release
  docs, perf, test, refactor, build, ci, chore -> no release on its own
-->

## What changed

<!--
Describe the user-visible behavior. To link the issues this change resolves in the
changelog, end the whole body with a paragraph containing only lines such as
"Closes #123", after the Checks section. docs/releasing.md explains why.
-->

## Release notes

<!--
This body becomes the commit message when the pull request is squashed, and
Release Please builds CHANGELOG.md from it. That file ships inside the VSIX, so
it is the Changelog tab on the Marketplace listing.

The title above is already the first entry. Add a nested commit block here for
each additional user-visible change, written for someone who uses the extension
and has never seen this repository. Delete this section if the title covers
everything.

docs/releasing.md has the exact form to copy. The markers are deliberately not
repeated here, because anything left unedited in this template would become a
real changelog entry.
-->

## Tests

<!-- Required. See docs/testing.md. -->

- [ ] I added or updated a test at the layer that owns the behavior I changed.
- [ ] The new test fails without my change (I verified this, not just assumed it).
- [ ] If this fixes a bug, a test reproduces the bug and fails without the fix.
- [ ] I did not weaken an existing test, widen a matcher, skip a case, or lower a coverage
      threshold to get a green build.
- [ ] Coverage thresholds in `scripts/coverage-policy.json` were raised if the baseline moved.

Which layers did you touch, and which tests cover them?

| Layer | Touched | Tests added or updated |
| --- | --- | --- |
| Unit (`test/unit/`) | no | |
| Tooling (`test/tooling/`) | no | |
| Webview (`test/webview/specs/`) | no | |
| Integration (`src/test/`) | no | |
| Packaging (`test/packaging/`) | no | |
| Performance (`test/performance/`) | no | |

<!--
If a change genuinely cannot be tested, delete the table and explain here why,
plus how you verified the behavior instead. Do not leave this section empty.
-->

## Checks

- [ ] `npm run preflight` passes locally, or I named the checks I ran and why that was enough.
- [ ] Documentation is updated if user-visible behavior or a contributor workflow changed.
- [ ] No secrets, credentials, telemetry, or new runtime dependencies were introduced.
- [ ] This description, the commit messages, and any new comments stand on their own: no reference
      to a private conversation, no local paths, no internal URLs.
