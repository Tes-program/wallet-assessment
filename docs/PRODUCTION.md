# Production readiness

Nothing here has been load tested or deployed. These are plans.

## Handling 1,000 transaction requests per second
1. **Measure first:** load test with realistic skew, watching latency, lock waits, pool waits, CPU and write volume.
2. Run several stateless API instances behind a load balancer.
3. Shorten lock time: the transfer makes several round trips while holding two locks. Moving the write steps into one
   statement or a database function would shorten it.
4. Hot wallets are the likely limit, since each serialises. Options: split a merchant wallet into several sub-balances,
   or append credits and fold them into the balance in batches. Both complicate the funds check.
5. Database: fast disks, tuned checkpoints and autovacuum, partition `ledger_entries` and archive deliveries and
   delivered jobs; read replicas for history and reconciliation, accepting some lag.
6. Workers claim one job per round trip: claim batches and send concurrently.
7. Only after that, consider splitting data across databases, which makes cross-shard transfers much harder.

## Several application and worker instances
Money safety relies on database locks and constraints, not process memory, so instances can be added. Workers
coordinate through `SKIP LOCKED` and leases. The migrator takes an advisory lock so only one runs at a time. Run
migrations as a deployment step, not at application start.

## Database connection exhaustion
Each process has a bounded pool (`DB_POOL_MAX`) and gives up after 5 s with 503; statements stop after 10 s.
Keep `instances x pool` below `max_connections` with headroom. Beyond that, add PgBouncer in transaction mode, checking
that it accepts the `statement_timeout` startup setting and running migrations on a direct connection (the migration
lock is per session). Add rate limiting at the gateway.

## Safe schema changes
- Expand, then contract: add, deploy code that writes both, backfill in batches, switch reads, remove later.
- Never edit an applied migration (the migrator tracks names only, so an edit is silently ignored).
- Set a `lock_timeout` so a migration fails instead of queueing all traffic behind it.
- Build indexes with `CONCURRENTLY`. The migrator wraps each file in a transaction, so it needs an opt-out first.
- Add constraints as `NOT VALID`, then validate.
- Rehearse on a production-sized copy.

## Recovering from failures
- Application: restart. Uncommitted work rolls back; clients and PaymentX retry; leases expire.
- Database: a synchronous standby and point-in-time recovery, with restores actually tested.
- After restoring to an earlier point, committed transfers can be **lost** while callers saw success. Agree a recovery
  point objective, reconcile against PaymentX settlement reports, ask for redelivery, and review client logs.
- Freeze money movement if integrity is in doubt.

## Detecting and investigating discrepancies
Schedule `reconcile` (on a replica as it grows) and page on exit code 2; alert if it has not run. To investigate:
take the wallet's first bad transaction from the report; read its ledger entries, deliveries and jobs; search logs by
reference and request id; look for manual SQL or a recent deployment. Fix with a new, approved correcting transaction
(not yet implemented), never by editing history.

## Securing and monitoring
- Authentication and ownership checks first (see [Architecture](ARCHITECTURE.md#security)).
- TLS everywhere; database not public; a least-privilege application role that does not own the tables.
- Secrets in a secret manager with rotation; support two webhook secrets during rotation; add a signed timestamp if
  the provider can.
- Rate limits, dependency scanning, audit of database access, retention rules for logs and delivery bodies.
- Separate liveness and readiness checks, and a worker heartbeat.
- Metrics and alerts: see [Architecture](ARCHITECTURE.md#metrics-and-alerts-to-add-before-production).
