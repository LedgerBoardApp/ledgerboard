# Synthetic Receipt Delivery Board

---

## Inbox <!-- ledgerboard-column:inbox -->
_Captured tickets awaiting triage and commitment._

- [ ] AO-003 — Let customers resend a receipt · P3 · area:project-alpha
    - **Description:** Add a resend action once queued delivery is in place.

---

## Next <!-- ledgerboard-column:next -->
_Accepted and ready to pull._

<!-- empty -->

---

## Doing <!-- ledgerboard-column:doing -->
_Actively receiving attention._

- [ ] AO-002 — Deliver receipts through a queue · P2 · area:project-alpha
    - **Description:** Checkout stops calling the mailer directly; a queue and worker deliver the receipt. Payment authorization stays synchronous. Design: docs/draw/examples/receipt-delivery/proposed/receipt-delivery.md
    - **Assignee:** contributor

---

## Review / Blocked <!-- ledgerboard-column:blocked -->
_Waiting for acceptance or an external dependency._

<!-- empty -->

---

## Done <!-- ledgerboard-column:done -->
_Delivered or conclusively closed._

- [x] AO-001 — Document the checkout receipt flow · P2 · area:project-alpha
    - **Description:** Record how checkout sends a receipt today.
    - **Assignee:** board-owner
