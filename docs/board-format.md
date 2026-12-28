# Board file format

Each board folder contains three files at its root. Do not rename them:

| File | Contents |
| --- | --- |
| `BOARD.md` | Tickets, their columns and optional details. |
| `KANBAN-CONFIG.md` | Board name, columns, people, labels, time zone and appearance. |
| `KANBAN-HISTORY.md` | Append-only semantic events; it is not a database. |

The current bundle format is v1. Older unversioned v1 bundles remain readable. Unknown v1
extension fields are preserved; an unsupported newer version is refused without changing files.
The [full Markdown contract](../BOARD-STANDARDS.md) is authoritative and includes an agent prompt.

## A ticket

```markdown
- [ ] AO-001 — Prepare the launch · P2 · area:product
    - **Description:** Check the plan and write down the next step.
    - **Assignee:** alex
```

The column is the section containing the ticket. `area` must name a configured label; an
assignee must name a configured person. Description and Assignee are optional. The `AO-` ID
is stable and never reused. A continuation of the description uses exactly six spaces:

```markdown
    - **Description:** First line of context.
      Another line of context.
```

Leave exactly one blank physical line between adjacent tickets:

```markdown
- [ ] AO-001 — First ticket · P1 · area:product

- [ ] AO-002 — Second ticket · P2 · area:product
```

Validation reports exact IDs and line numbers for separators, description continuations, mixed
line endings and a first source/serialized difference. See [troubleshooting](troubleshooting.md)
for fixes.
