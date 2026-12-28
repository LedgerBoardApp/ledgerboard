# LedgerBoard product origin

## Permanent trust boundary

The canonical application URL is `https://ledgerboard.app/`.
`https://www.ledgerboard.app/` is redirect-only, not a second application origin.
The landing page is the canonical root. `/about/` remains an alias for existing bookmarks;
its canonical address is `/`. `/diagram/` is the separate Studio entry.
`https://api.ledgerboard.app` is the reviewed OAuth-broker service origin for the optional cloud connector;
it is not a second application origin and no application storage or service worker state
belongs to it.
`clouddev.blog` remains the blog origin; `ricky-g.com` remains the maintainer site.
Neither is a product runtime or a fallback for folder access.

Browser storage, service workers, and folder-permission grants belong to an origin (scheme,
host, and port). A redirect does not migrate them. Future hosting provider changes must preserve the origin:
HTTPS on `ledgerboard.app`, using the default port, with the application at `/`. Do not advertise
temporary `github.io` addresses as places to grant persistent folder access. The offline HTML
file and VS Code extension do not depend on this hosting setup.

The product privacy and permission model is enforced separately by the
[web privacy and trust boundary](web-privacy.md). Hosting at the canonical origin does not by
itself authorize persistent folder access, connector access, or analytics.

This document is a launch prerequisite, not evidence that the domain is owned or the hosted app
is available. No change to `BOARD.md`, `KANBAN-CONFIG.md`, or `KANBAN-HISTORY.md` is required.

## Private ownership and recovery record

The product maintainer is responsible for domain custody and renewal. Before changing DNS,
complete an operational record in an owner-controlled password manager or restricted operations
store, outside public source control. Do not put its contents in commits, issues, or PRs.

The private record must contain the registrar and DNS provider, intended legal registrant,
account identifiers, expiry date and renewal term, auto-renew status, current payment method,
renewal notification recipients, and a named operational owner. Verify registration and billing
in the registrar account; public DNS or redacted RDAP is not proof of account control.

Enable multi-factor authentication for both registrar and DNS accounts, retain recovery codes
securely, and verify recovery contacts through an address independent of this domain. Record
where backup authenticators are held and how authorized recovery works. Confirm transfer lock,
registrant privacy where supported, and current contact details. Use a unique password and the
least-privileged DNS access available.

Record an owner-managed expiry reminder at least 60 days before expiry and check renewal
success before expiry. Review contact, payment, MFA, and recovery readiness at least annually.
Keep a recoverable DNS zone export and the last known-good hosting configuration in the private
record. Never store passwords, API keys, payment details, recovery codes, personal contacts,
or registrar screenshots in this repository.

## GitHub Pages verification and publication order

The intended Pages owner is `LedgerBoardApp`. The publishing repository must belong to that
organization before using its verified domain; verification under a personal account is not a
substitute.

1. Confirm the private ownership record and organization-owner access.
2. Complete GitHub Pages domain verification in the `LedgerBoardApp` organization settings.
   Add `ledgerboard.app` under **Settings > Pages > Add a domain**, publish the exact TXT name
   and value GitHub supplies, and select **Verify** after propagation. Keep the TXT record.
   An organization profile "Verified" badge is not proof of Pages domain verification:
   organization profile verification and Pages domain verification are separate controls.
3. Select the approved publishing repository and source. Set its Pages custom domain to
   `ledgerboard.app` before publishing the routing A/AAAA and CNAME records below.
4. Publish only the reviewed DNS records, wait for propagation, and check Pages' DNS result.
5. Wait for certificate issuance, enable **Enforce HTTPS**, then complete the launch checks.
   DNS propagation and HTTPS availability can each take up to 24 hours.

The product repository publishes through the manual `Pages` Actions workflow. It can stage a
validated exact `main` commit at the repository Pages URL, then the reviewed domain cutover
moves `ledgerboard.app` from the placeholder Pages repository to the product repository.
For an Actions publishing source, the repository Pages setting controls the domain; a `CNAME`
file is ignored and is not required in the artifact.

## DNS design

These are planned records, not a claim about the live zone. Confirm GitHub's current published
addresses before applying them. A TTL of 3600 seconds is suitable for normal operation; record
any temporary migration TTL in the private operations record.

| Name | Type | Planned value |
| --- | --- | --- |
| `ledgerboard.app` | A | `185.199.108.153` |
| `ledgerboard.app` | A | `185.199.109.153` |
| `ledgerboard.app` | A | `185.199.110.153` |
| `ledgerboard.app` | A | `185.199.111.153` |
| `ledgerboard.app` | AAAA (if IPv6 is enabled) | `2606:50c0:8000::153` |
| `ledgerboard.app` | AAAA (if IPv6 is enabled) | `2606:50c0:8001::153` |
| `ledgerboard.app` | AAAA (if IPv6 is enabled) | `2606:50c0:8002::153` |
| `ledgerboard.app` | AAAA (if IPv6 is enabled) | `2606:50c0:8003::153` |
| `www.ledgerboard.app` | CNAME | `ledgerboardapp.github.io` (no repository path) |
| GitHub-supplied Pages challenge name | TXT | Exact value supplied to the organization owner |
| `ledgerboard.app` | CAA | `0 issue "letsencrypt.org"` |
| `ledgerboard.app` | CAA | `0 issuewild ";"` |

Use all four A records. If IPv6 is enabled, use all four AAAA records alongside A, not instead
of A. A provider-supported ALIAS/ANAME to `ledgerboardapp.github.io` is an alternative to the
apex address records, not an additional conflicting configuration. Do not use an apex CNAME.
The `www` CNAME must point directly to the organization's Pages hostname, not to a repository
path or to the apex. With the apex set as the custom domain, Pages supplies the `www` redirect.
The `issuewild` value denies wildcard certificate issuance while the `issue` value permits the
Let's Encrypt certificate that GitHub Pages requests.

Do not publish wildcard DNS records. Remove conflicting parking/forwarding address records
before enabling Pages routing; preserve unrelated records and the verification TXT. Keep
the registrar's delegation consistent with the reviewed DNS provider. If DNSSEC is enabled,
confirm the DS record matches the provider's active signing keys after any provider change.

## Source-controlled guard

`scripts/product-origin-policy.json` is the machine-readable DNS and runtime policy for this
design. It fixes the apex, redirect-only `www` alias, GitHub Pages host, A and AAAA sets, CAA
authorization, the exact `https://api.ledgerboard.app` broker origin approved for provider
authentication, and the rule that `clouddev.blog` and `ricky-g.com` remain outside the product
runtime role. Other LedgerBoard subdomains are not approved implicitly.

Run `npm run check:origin` before changing origin-related source. The check scans tracked and
untracked repository content, rejects a drifted policy, rejects product runtime URLs outside the
canonical application origin and explicitly approved service origins, and rejects committed
environment files or recognizable registrar, DNS, GitHub, and generic provider credential material
without echoing a matched value. `npm run privacy:scan` remains a separate public-repository privacy
gate.

## HTTPS and certificate expectations

GitHub Pages provisions and renews its managed certificate through Let's Encrypt. The CAA
policy must permit `letsencrypt.org`; inspect inherited CAA restrictions and any existing
`issue`/`issuewild` records before changing the zone. Do not add an unreviewed issuer just to
make provisioning work. Recheck CAA compatibility before changing hosting providers.

Require a trusted, unexpired certificate valid for both `ledgerboard.app` and
`www.ledgerboard.app`, including TLS on the redirect host. Enable HTTPS enforcement and verify
that both HTTP entry points finish at `https://ledgerboard.app/`. The `.app` TLD is HSTS
preloaded, so browser access requires working HTTPS from the outset, including on `www`.
Do not bypass certificate validation to pass a launch check.

Monitor certificate validity and HTTPS availability externally without adding runtime telemetry
to the app. Keep the owner, alert destination, and certificate-expiry response procedure in the
private operations record. Hosting renewal does not replace registrar renewal.

## Launch verification

Run DNS, HTTPS, certificate, redirect, and mixed-content checks from two independent networks,
for example fixed broadband and a mobile connection.
Two public resolvers queried from one machine are not two independent networks.
Record the UTC timestamp, network category, expected
and actual result, and pass/fail for each check; keep identifying network details private.

Check apex A and AAAA against the selected design, `www` CNAME against the organization's Pages
hostname, authoritative NS, CAA, and the organization verification TXT. Absent AAAA is acceptable
only if IPv6 was intentionally not enabled. Check IPv4 and IPv6 reachability when both are
published. Public resolver checks supplement, but do not replace, the network checks.

For each network, inspect the browser certificate chain, host coverage, and validity for apex
and `www`. Load both HTTPS hosts and both HTTP entry points. Require a successful app response
at the apex and a permanent `www` redirect (301 or 308) to the apex, preserving path and query,
without a loop or HTTPS downgrade. Check the root and a known supported app URL.
In browser developer tools, confirm no mixed-content warnings, blocked assets, or unexpected
third-party runtime requests. Use an isolated sample board, never real board content.

Do not announce a public Pages launch or persistent folder-permission workflow until the
private ownership checks, organization verification, and both network checklists pass.
`npm run privacy:scan` and the tooling policy tests cover public repository content; they do
not certify live domain ownership, DNS, or TLS.

## Recovery and provider changes

Restore a reviewed known-good zone and hosting configuration if a change fails. Preserve the
canonical origin and its verification record. Keep the existing host available during a planned
DNS migration until caches expire and both network checklists pass on the new host.
If retiring a Pages binding, remove its Pages DNS routing records before unlinking the custom
domain or deleting the publishing repository. Retain organization verification to prevent
takeover while the domain is unused. Do not replace the product origin with a maintainer/blog
URL during an outage.

## Public preparation evidence

Read-only observations on 2026-12-07 UTC, after registration. These supersede the earlier
negative registry and DNS lookups. These checks did not change hosting or DNS configuration.

| Check | Observed result | Launch consequence |
| --- | --- | --- |
| Registry RDAP via `https://rdap.org/domain/ledgerboard.app` | HTTP 200; registered domain, registrar Cloudflare | Registration corroborated, not proof of intended owner account control |
| Google and Cloudflare DNS-over-HTTPS: NS | Both return `martin.ns.cloudflare.com` and `opal.ns.cloudflare.com` | Cloudflare delegation publicly visible |
| Direct authoritative NS queries to both named servers | Both return the same NS set | Authoritative delegation confirmed |
| Direct authoritative routing queries | Apex A at `martin` returns SOA only (NODATA); `www` CNAME at `opal` returns NXDOMAIN | App-routing records not configured |
| Google DNS-over-HTTPS: apex A/AAAA | `Status: 0`, no answers (NODATA), Cloudflare SOA | Domain exists but neither address record is published |
| Cloudflare DNS-over-HTTPS: apex A/AAAA | `Status: 0`, no answers (NODATA), Cloudflare SOA | Same result from a second resolver, not a second client network |
| Google DNS-over-HTTPS: `www` CNAME | `Status: 3` (NXDOMAIN), Cloudflare SOA | Redirect-host routing not configured |
| Cloudflare DNS-over-HTTPS: `www` CNAME | `Status: 3` (NXDOMAIN), Cloudflare SOA | Redirect-host routing not configured |
| HTTPS HEAD for apex and `www` | curl exit 6, host could not resolve | TLS, redirect, and browser smoke checks blocked |
| Certificate transparency via CertSpotter | No issuance records returned | No public certificate evidence is available for either host |
| `GET /repos/LedgerBoardApp/ledgerboard` and Pages endpoint | `has_pages: false`; Pages API HTTP 404 | The organization-owned repository has no enabled Pages configuration |
| Public `LedgerBoardApp` organization lookup | Organization exists, has one public `.github` repository, and reports `is_verified: false` | The organization exists, but it has no public organization-profile verification; this is separate from Pages domain verification |
| Authenticated organization membership lookup | Active organization administrator membership | GitHub organization administration is available in the current authenticated context |

Registration does not verify account control, multi-factor authentication, recovery readiness,
or renewal configuration. No private registrar account details or expiry dates are recorded here.
The 2026-12-08 live cutover check superseded part of that earlier negative network evidence:

- `ledgerboard.app` resolves to all four planned GitHub Pages IPv4 addresses and returns
  HTTP 200 over HTTPS.
- `www.ledgerboard.app` returns a permanent HTTPS 301 to the apex, preserving path and query.
- GitHub reports the custom domain `ledgerboard.app` as verified with HTTPS enforcement for
  `LedgerBoardApp/ledgerboardapp.github.io`.
- The verified domain currently serves a 1 KB "web application is coming soon" placeholder,
  not the self-contained LedgerBoard application.
- `LedgerBoardApp/ledgerboard` is now workflow-enabled for Pages without taking the custom
  domain; the verified domain binding remains on the placeholder repository until staging
  and cutover.

Cloudflare account MFA, privacy, recovery, expiry/renewal evidence, two-network launch checks,
and the actual cutover from the placeholder Pages repository to `LedgerBoardApp/ledgerboard`
remain pending.

## Remaining owner-only blocker

The authenticated environment can inspect public GitHub state but does not expose the registrar or
DNS-provider account. Registration therefore does not prove that the intended owner controls the
Cloudflare account or that renewal and recovery are safe.

Complete these checks privately before attempting the Pages binding:

- [ ] Confirm the intended registrant and billing account in Cloudflare.
- [ ] Enable and verify Cloudflare account MFA, recovery contacts, recovery codes, session review,
  registrar lock, privacy, and auto-renew without copying any value into the repository.
- [ ] Record the public registration's actual expiry, renewal term, payment ownership, at-least
  60-day reminder, and 30-day and 7-day escalation dates in the private operations record.
- [ ] Review the authoritative Cloudflare zone and remove only reviewed parking or forwarding
  conflicts; do not alter unrelated records.
- [ ] Configure the `LedgerBoardApp` organization to require 2FA, review its owners and active
  recovery access, and retain the organization verification controls.
- [x] Verify the `ledgerboard.app` Pages domain and retain HTTPS enforcement at the organization
  Pages owner; the GitHub Pages API reports `protected_domain_state: verified`.
- [x] Transfer the Pages publishing repository to `LedgerBoardApp`; a verified organization
  domain remains separate from repository Pages configuration.
- [x] Publish and observe the reviewed A and `www` routing records, HTTPS certificate, and
  permanent redirect.
- [ ] Run the product repository's first protected Pages deployment at its default Pages URL,
  smoke-test it, then move the custom domain binding from
  `LedgerBoardApp/ledgerboardapp.github.io` to `LedgerBoardApp/ledgerboard`.
- [ ] Repeat DNS, certificate, redirect, and mixed-content checks from two independent networks and
  record the pass/fail evidence outside private account material.

After the Pages workflow is merged, every deployment is a production promotion of a published,
non-prerelease GitHub Release tag through the workflow's `release_tag` input, so exact
canonical-origin, HTTPS redirect, PWA cache, served build identity, offline, fallback, and
no-egress assertions are always blocking. An untagged build is a preview artifact that is never
deployed. Rollback promotes an earlier release tag through the same workflow and smoke gate; see
[Releasing](releasing.md#web-app-promotion-retry-and-rollback).

The exact blocker is owner-account access, not a missing public source change: public registration
and organization administration exist, and DNS/TLS/domain verification are live. Registrar
control, MFA/recovery/renewal, the destination repository binding, and two-network checks have not
been demonstrated in one complete private operations record.

## References

- [GitHub Pages custom-domain DNS and redirects](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/managing-a-custom-domain-for-your-github-pages-site)
- [GitHub Pages domain verification](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/verifying-your-custom-domain-for-github-pages)
- [GitHub Pages HTTPS and mixed content](https://docs.github.com/en/pages/getting-started-with-github-pages/securing-your-github-pages-site-with-https)
- [GitHub Pages custom-domain troubleshooting, including CAA](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/troubleshooting-custom-domains-and-github-pages)
- [Google Registry: HTTPS requirements for .app](https://www.registry.google/tlds/)
