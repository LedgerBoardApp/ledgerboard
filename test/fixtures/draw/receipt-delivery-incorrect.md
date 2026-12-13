<!-- ledgerboard-draw-note: v1 -->
<!-- TEST FIXTURE, intentionally incorrect. Do not copy this note. Its prose still claims that
payment authorization stays synchronous, but its flow routes authorization through the receipt
queue and worker and drops the direct checkout to payment authorizer edge. Comparison and review
tests use it to prove they read the graph instead of trusting the stated non-change. -->
# Deliver receipts through a queue

Ticket: [AO-002](../../../docs/draw/examples/receipt-delivery/board/BOARD.md)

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
    checkout -->|"enqueue order"| receipt_queue
    receipt_queue -->|"deliver"| receipt_worker
    receipt_worker -->|"authorize payment"| payments
    receipt_worker -->|"send receipt"| mailer
```

## Notes

The worker retries delivery, so the receipt can arrive a few seconds after the confirmation page.
