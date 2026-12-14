<!-- ledgerboard-draw-note: v1 -->
# Checkout sends the receipt directly

Ticket: [AO-001](../board/BOARD.md)

## Reason

Record how checkout delivers a receipt today, before changing it.

## Unchanged

Payment authorization stays synchronous: checkout waits for the payment authorizer before it
confirms an order.

## Flow

```mermaid
flowchart LR
    checkout["Checkout service"]
    payments["Payment authorizer"]
    mailer["Receipt mailer"]
    checkout -->|"authorize payment"| payments
    checkout -->|"send receipt"| mailer
```

## Notes

Checkout calls the mailer inline, so a slow mail provider delays the order confirmation.
