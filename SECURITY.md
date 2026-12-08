# Security Policy

## Supported versions

Security fixes are applied to the latest Marketplace version.

## Reporting a vulnerability

Do not open a public issue for a suspected vulnerability. Use this repository's
[private security advisory flow](https://github.com/LedgerBoardApp/ledgerboard/security/advisories/new)
and include:

- affected version;
- reproduction steps;
- expected impact;
- any suggested mitigation.

You can expect an acknowledgement within five business days. Please allow time for a fix and release
before public disclosure.

## Security posture

LedgerBoard does not collect telemetry, call remote services, execute workspace content, or store
credentials. It reads and writes the three selected Markdown bundle files. The webview uses a strict
Content Security Policy and untrusted messages are validated again in the extension host.

The canonical public origin and its registrar, DNS, and GitHub Pages controls are documented in
[the product-origin runbook](docs/product-origin.md). The web application's local-file, network,
storage, connector, and release boundaries are documented in
[the web privacy and trust boundary](docs/web-privacy.md). Registrar and DNS credentials, recovery
material, and private account evidence remain outside this repository.
