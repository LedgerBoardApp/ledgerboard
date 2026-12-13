<!-- ledgerboard-draw-note: v1 -->
# Deliver receipts through a queue

Ticket: [AO-002](../board/BOARD.md)

## Reason

Checkout stops calling the mailer directly. It puts the receipt on a queue and a worker delivers
it, so a slow or unavailable mail provider no longer delays or fails the order confirmation.

## Unchanged

Payment authorization stays synchronous: checkout still waits for the payment authorizer before it
confirms an order. Only receipt delivery becomes asynchronous.

## Flow

```mermaid
flowchart LR
    checkout["Checkout service"]
    payments["Payment authorizer"]
    receipt_queue["Receipt queue"]
    receipt_worker["Receipt worker"]
    mailer["Receipt mailer"]
    checkout -->|"authorize payment"| payments
    checkout -->|"enqueue receipt"| receipt_queue
    receipt_queue -->|"deliver"| receipt_worker
    receipt_worker -->|"send receipt"| mailer
```

## Notes

The worker retries delivery, so the receipt can arrive a few seconds after the confirmation page.
