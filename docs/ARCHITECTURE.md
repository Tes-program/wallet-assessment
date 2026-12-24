# Architecture

## Structure
A modular monolith: one codebase, one PostgreSQL database, two processes (API and notification worker) and command-line
tools. No ORM: SQL is visible, and locking is explicit.

```
src/customers, wallets, transfers, webhooks   HTTP features (controller, input rules, service)
src/notifications, worker.ts                  outbox, worker, simulated provider
src/reconciliation, reconcile.ts              consistency report
src/database                                  pool, transaction helper, migrator
src/common                                    money, errors, request ids, logging
migrations/                                   numbered SQL files, applied once each
```

## Database design
```mermaid
erDiagram
    customers ||--o{ wallets : owns
    wallets |o--o{ transactions : "source (transfers only)"
    wallets ||--o{ transactions : destination
    transactions ||--|{ ledger_entries : "debit and credit"
    wallets |o--o{ ledger_entries : affects
    transactions ||--o{ payment_events : "accepted event ids"
    transactions |o--o{ webhook_deliveries : "resulted from"
    transactions ||--o{ notification_jobs : announces
    wallets ||--o{ notification_jobs : notifies

    customers {
        uuid id PK
        text name
        text email "unique, ignoring case"
    }
    wallets {
        uuid id PK
        uuid customer_id FK
        char currency "NGN only"
        bigint balance "kobo, >= 0"
    }
    transactions {
        uuid id PK
        text type "transfer or deposit"
        text reference "unique per source (transfer) or globally (deposit)"
        uuid source_wallet_id FK "null for deposits"
        uuid destination_wallet_id FK
        bigint amount "> 0"
    }
    ledger_entries {
        bigint id PK
        uuid transaction_id FK
        uuid wallet_id FK "or system_account, exactly one"
        text system_account "PAYMENTX_CLEARING"
        text direction "debit or credit, one of each per transaction"
        bigint amount "> 0"
        bigint balance_after "wallet entries only"
    }
    payment_events {
        text event_id PK
        uuid transaction_id FK
    }
    webhook_deliveries {
        bigint id PK
        bytea body "exact signed bytes"
        text outcome
        uuid transaction_id FK "null when rejected"
    }
    notification_jobs {
        uuid id PK "also the notification id"
        uuid transaction_id FK "unique with wallet_id"
        uuid wallet_id FK
        text status "pending, processing, delivered, dead"
        int attempts
        uuid lease_token
    }
```
`sim_provider_notifications` and `sim_provider_control` stand in for an external system and are not part of the model.

Money is `bigint` kobo, never floating point; values beyond JavaScript's safe integer range are refused.
`transactions`, `ledger_entries` and `payment_events` reject UPDATE, DELETE and TRUNCATE by trigger. Customers, wallets,
jobs and deliveries reject DELETE and TRUNCATE. A database owner can disable triggers, so production needs a separate,
less privileged application role.

## Ledger and balances
Each transaction has one debit and one credit of the same amount. A transfer debits one wallet and credits another. A
deposit debits the `PAYMENTX_CLEARING` system account (what PaymentX owes us) and credits a wallet. Corrections would be
new, opposite transactions, never edits (reversals are not implemented).

The balance is stored on the wallet **and** explained by the ledger. Reading it is one row, and that row is what gets
locked. The cost is two copies: they change in one database transaction, and reconciliation compares them. The database
does not itself enforce debit = credit.

## Concurrency
Every money operation is one database transaction at READ COMMITTED with explicit row locks.
- A transfer locks both wallets in one statement ordered by id (`FOR NO KEY UPDATE`) **before** reading anything it
  decides on. Opposite transfers therefore queue instead of deadlocking.
- A deposit locks its one wallet before writing.
- `CHECK (balance >= 0)` and relative updates (`balance = balance + x`) are a second line of defence.
- Deadlock and serialisation errors are retried, three attempts in total.

The consequence: operations on one wallet run one at a time.

## Idempotency
| Operation | Key | Identical repeat | Conflicting repeat |
|---|---|---|---|
| Transfer | (source wallet, reference) | 200, original | 409 |
| Deposit | provider reference, and event id | 200 `duplicate` | 409 |
| Notification | job id | provider counts it once | not applicable |

Transfers look the reference up after locking and **before** checking funds, so a retry succeeds even if the original
emptied the wallet. Unique indexes back every key. A failed transfer is not stored, so its reference can be used again.

## Webhook processing
1. The raw bytes are kept and the HMAC-SHA256 verified in constant time. Failures: 401, nothing stored.
2. The delivery is committed as `received`.
3. The payload is validated; then, in one transaction, classified by event id and reference, or credited.
4. On a unique violation (a concurrent delivery won) the transaction rolls back and is classified again.
5. The final outcome is stored; for a credit, in the same transaction as the money.

## Background processing
Jobs are inserted in the money's own transaction (an outbox), one per affected wallet, so a committed transaction
cannot lose its job and a rolled-back one cannot send. The worker claims one job with `FOR UPDATE SKIP LOCKED` under a
lease, calls the provider outside any database transaction, and records the result only if it still holds the lease.
Failures back off exponentially; after the last attempt the job is `dead`. Several workers can run.

**Delivery guarantee: at-least-once sending.** One visible notification depends on the provider ignoring a repeated
`notificationId`, which the simulated one does. Remaining windows:
- a crash or database loss after the provider accepts sends it again;
- the same on the last attempt leaves an accepted notification marked `dead`;
- a timed-out call is abandoned, not cancelled, and may still arrive;
- a process frozen beyond its lease can send alongside the new owner;
- notifications are not ordered.

"The transaction succeeds but publishing the job fails" cannot happen: a failed job insert rolls the money back. The
cost is that a broken job table stops payments.

## Failure recovery
| Failure | What happens |
|---|---|
| Process dies before COMMIT | PostgreSQL rolls back. The client retries with the same reference; PaymentX redelivers. |
| Process dies after COMMIT, before replying | The retry returns the original. |
| Worker dies | The lease expires and the job is claimed again. |
| Provider outage | Payments continue; jobs back off, then go `dead` if the outage outlasts the attempts. |
| Database busy or unreachable | 503 with `Retry-After`; nothing partial is committed. |
| Delivery left `received` | The process died while handling it; the provider's redelivery is processed normally. |

## Database optimisation
History pages were sequential scans of the whole ledger. An index on `(wallet_id, created_at DESC, id DESC)` took the
first page of the busiest wallet from 33 ms to 1.5 ms on 200,000 entries. Selective amount filters remain slower.
Method and limits: [PERFORMANCE.md](PERFORMANCE.md).

## Security
- Input is validated against an allow-list; unknown fields are rejected; amounts are positive safe integers with no
  string coercion in JSON bodies.
- All values reach SQL as parameters. Dynamic history SQL is assembled only from fixed fragments.
- Secrets come from the environment; `.env` is not committed.
- Bodies are limited to 16 KB (webhook 64 KB); history pages to 100.
- Business errors have specific statuses; unexpected errors return a generic body and are logged.

### Authentication and authorisation (not implemented)
The brief assumes a trusted authentication layer. In production it would pass a verified customer id to a guard on the
customer-facing controllers:

| Endpoint | Rule |
|---|---|
| `POST /customers`, `POST /wallets` | The customer id comes from the token, never from the body |
| Wallet, balance, history | `wallets.customer_id` = caller |
| `POST /transfers` | The caller owns the **source** wallet, checked inside the transaction |
| `GET /transfers/:id` | The caller owns the source or destination |
| `POST /webhooks/paymentx` | Authenticated by signature, not by customer |

A wallet that is not the caller's would answer 404, so ids cannot be probed. **As built, anyone who can reach the API
can move money from any wallet.**

## Observability
JSON logs, one line each. Every request has an `x-request-id` and an access line (route pattern, status, duration).
Transfer and webhook lines carry the client or provider reference and transaction id. Unexpected errors are logged with
code and stack; failed job attempts with job and transaction id (a job marked dead because its worker never reported
back is logged with the job id only). Names, emails, bodies, signatures and secrets are not logged.
`GET /health` checks that the API can query the database; it does not check the worker.

### Metrics and alerts to add before production
| Metric | Alert when |
|---|---|
| Request rate, error rate, latency by route | 5xx or 503 above baseline; slow p99 on money routes |
| Database pool waiting count, connections used | Sustained waiting; near `max_connections` |
| Lock waits, deadlocks, transaction retries | Sharp rise |
| Oldest pending job age; dead jobs | Age above a few minutes; any new dead job |
| Worker heartbeat | No worker activity |
| Webhook outcomes | Any `conflict`; rise in `failed` or signature failures; `received` older than a minute |
| Time since last successful reconciliation; its result | Overdue; **any** discrepancy (page someone) |
| `PAYMENTX_CLEARING` total against provider settlement | Any mismatch |
| Disk, replication lag, backup age | Standard thresholds |
