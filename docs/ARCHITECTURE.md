# Architecture

ProofPay is an Express application backed by SQLite. The static browser UI calls REST endpoints, while the server owns every state transition and all PayPal and AI communication.

```mermaid
flowchart LR
  B[Browser UI] --> A[Express API]
  A --> S[State machine + SQLite ledger]
  A --> AI[AI verifier]
  A --> PP[PayPal Sandbox REST API]
  PP -->|signed webhook| A
```

## Payment safety

- PayPal runs in sandbox mode only; the process refuses any other environment.
- The client never supplies a payment amount: the server reads it from SQLite.
- Capture requests use a milestone-specific idempotency key, and state guards reject duplicate captures.
- Webhooks are signature-verified and audit-only. They never capture, void, or otherwise move money.

## AI safety

The server validates generated milestone plans, evaluates deterministic criteria itself, requires verbatim AI evidence to occur in the submitted text, and routes low-confidence results to human review.

## Hosting

The included `render.yaml` runs the service on Render. SQLite storage is ephemeral on the standard web-service setup, so the demo project seeds itself whenever the database is empty.
