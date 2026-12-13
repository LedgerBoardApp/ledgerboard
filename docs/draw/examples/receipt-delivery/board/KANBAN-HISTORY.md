# Kanban History

Append-only semantic event ledger for the visual Kanban.

## Events
    {"at":"2026-01-05T09:00:00.000Z","card":"AO-001","event":"baseline","to":"inbox","area":"project-alpha","priority":"P2","title":"Document the checkout receipt flow"}
    {"at":"2026-01-05T10:00:00.000Z","card":"AO-001","event":"moved","from":"inbox","to":"done","area":"project-alpha","priority":"P2","title":"Document the checkout receipt flow"}
    {"at":"2026-01-06T09:00:00.000Z","card":"AO-002","event":"created","to":"next","area":"project-alpha","priority":"P2","title":"Deliver receipts through a queue"}
    {"at":"2026-01-06T10:00:00.000Z","card":"AO-002","event":"moved","from":"next","to":"doing","area":"project-alpha","priority":"P2","title":"Deliver receipts through a queue"}
    {"at":"2026-01-07T09:00:00.000Z","card":"AO-003","event":"created","to":"inbox","area":"project-alpha","priority":"P3","title":"Let customers resend a receipt"}
