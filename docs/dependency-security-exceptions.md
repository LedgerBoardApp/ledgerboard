# Dependency Security Exceptions

The dependency security workflow performs two audits:

1. A production-only audit with no exceptions.
2. A full dependency audit where only the exact, active exceptions in
   `scripts/dependency-audit-exceptions.json` may pass.

Every exception has an owner, expiration date, remediation reference, and reason. New high or critical
findings fail the workflow, as do expired exceptions and any production finding.
Dependency Review uses the same exact advisory IDs, while the full audit enforces each exception's expiry.

There are currently no dependency security exceptions.
