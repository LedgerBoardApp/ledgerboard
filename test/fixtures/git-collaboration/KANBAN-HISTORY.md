# Kanban History

Append-only semantic event ledger for the visual Kanban.

## Events
    {"at":"2026-01-05T09:00:00.000Z","card":"AO-001","event":"baseline","to":"inbox","area":"team-ops","priority":"P2","title":"Establish the synthetic board ownership model"}
    {"at":"2026-01-05T10:00:00.000Z","card":"AO-001","event":"moved","from":"inbox","to":"doing","area":"team-ops","priority":"P2","title":"Establish the synthetic board ownership model"}
    {"at":"2026-01-05T11:00:00.000Z","card":"AO-001","event":"moved","from":"doing","to":"done","area":"team-ops","priority":"P2","title":"Establish the synthetic board ownership model"}
    {"at":"2026-01-06T09:00:00.000Z","card":"AO-002","event":"created","to":"next","area":"team-ops","priority":"P2","title":"Review the evidence-backed board proposal","actor":"coding-agent"}
    {"at":"2026-01-06T10:00:00.000Z","card":"AO-002","event":"updated","to":"next","changes":["assignee"],"previousAssignee":null,"assignee":"contributor","area":"team-ops","priority":"P2","title":"Review the evidence-backed board proposal","actor":"board-owner"}
