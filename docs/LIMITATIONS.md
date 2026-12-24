# Known limitations

Requirement-by-requirement status: [REQUIREMENTS.md](REQUIREMENTS.md).

## Assumptions
- One currency (NGN); amounts are integers in kobo. Ids are UUIDs (the brief's `wallet-001` is illustrative).
- `type` in history means debit or credit; `transactionType` means transfer or deposit.
- Wallets open at zero, so there are no opening-balance records.
- References are 1-100 printable ASCII characters.
- Unsupported webhook events answer 422, which a provider may keep retrying.

## Not built
- Authentication, authorisation, rate limiting.
- Reversals, refunds, corrections, withdrawals.
- Scheduling or alerting for reconciliation; comparison with provider statements.
- Metrics, CI, linting, load testing, containers for the API and worker.
- Read endpoints for customers, webhook deliveries or notification jobs.

## Known weaknesses and technical debt
- The database does not enforce debit = credit or that balances match the ledger.
- A busy wallet serialises. Deadlock retries have no delay.
- A changed currency or status on an already processed deposit answers 422, not 409 (nothing is credited).
- JSON parsing rounds values such as `100.0000000000000001` to `100` before validation.
- A selective history filter reads the wallet's whole history.
- A cursor is not tied to the filters it was issued with.
- Webhook signatures have no timestamp; one secret, no rotation.
- Delivery records and finished jobs are never archived.
- Backoff has no jitter; dead jobs are requeued by hand; a worker handles one job at a time.
- Transactions created before migration 004 have no notification jobs.
- The history index is built without `CONCURRENTLY`; the migrator has no checksums.
- Database error messages are logged and could quote a value.
- The simulated provider shares the application database.
- Tests share one database and leave data behind.

## Next, in order
1. Authentication, ownership checks and a least-privilege database role.
2. Database-level check that each transaction balances (deferred constraint trigger).
3. Scheduled reconciliation with alerts, and provider settlement comparison.
4. Reversal transactions.
5. Metrics, then a load test with a hot wallet.
