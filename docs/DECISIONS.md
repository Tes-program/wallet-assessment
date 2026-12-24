# Architecture decision records

## 1. Stored balance beside a double-entry ledger
**Problem.** Balances must be exact, explainable, never negative, and fast to read.
**Alternatives.** (a) Sum the ledger on every read. (b) A balance column only. (c) Both.
**Decision.** Both, updated in one database transaction.
**Rationale.** The balance is one row to read and to lock; the ledger explains every change and keeps a running
`balance_after`.
**Limitations and trade-offs.** Two copies can drift through a bug or manual SQL. Reconciliation detects this but
nothing prevents it at the database level, and debit = credit is enforced only by application code.

## 2. Pessimistic row locks with reference-based idempotency
**Problem.** Concurrent and repeated transfers must not overdraw, double-pay or deadlock.
**Alternatives.** (a) SERIALIZABLE isolation with retries. (b) Optimistic version column. (c) A conditional update
(`... WHERE balance >= x`) alone. (d) Lock both wallets first, then decide.
**Decision.** (d), locking in id order, then looking up the reference, then checking funds. A unique index on
(source wallet, reference) backs the lookup.
**Rationale.** Every decision is made on data nobody else can change, which is easy to reason about and to explain.
A conditional update protects funds but not the replay-before-funds rule.
**Limitations and trade-offs.** One wallet's operations are serialised, which limits a very busy wallet. Failed attempts
are not stored, so a reference refused for funds can succeed later.

## 3. Transactional outbox in PostgreSQL for notifications
**Problem.** A committed payment must not lose its notification, and an outage must not block payments.
**Alternatives.** (a) Call the provider during the request. (b) Publish to Redis or RabbitMQ after commit.
(c) A job table written with the money, polled by a worker.
**Decision.** (c), with `SKIP LOCKED`, leases, exponential backoff and a `dead` state.
**Rationale.** It removes the gap between commit and publish without adding infrastructure.
**Limitations and trade-offs.** Polling and job writes load the main database; delivery is at-least-once; a fault in the
job table stops payments; very high volume would justify relaying the outbox to a broker.

## 4. Verify the raw webhook body, then classify using unique constraints
**Problem.** Deliveries can be forged, repeated, concurrent, or describe one deposit under different event ids.
**Alternatives.** (a) Verify a re-serialised parsed body. (b) Deduplicate on event id only. (c) Verify the bytes, and
deduplicate on both reference and event id with database constraints.
**Decision.** (c). Every verified delivery is stored before processing.
**Rationale.** Re-serialising changes bytes; event id alone lets a new id credit the same deposit again; only the
database can arbitrate between several application instances.
**Limitations and trade-offs.** The signature has no timestamp, so old requests can be replayed (harmlessly for money).
Delivery records grow without limit. The credit happens during the request, so the provider waits for our database.

## 5. Keyset pagination on (created_at, id)
**Problem.** History must be deterministic while new rows arrive, and fast at any depth.
**Alternatives.** OFFSET/LIMIT; keyset.
**Decision.** Keyset, with microsecond timestamps in the cursor, a matching index, and entries dated by
`clock_timestamp()` while the wallet lock is held.
**Rationale.** New rows cannot shift later pages, and late commits cannot appear behind the cursor.
**Limitations and trade-offs.** No jumping to page N; ordering assumes the server clock does not step backwards.
