# AI usage reflection

## Tools and how they helped
I used Claude Code (Anthropic; model Claude Sonnet 5.6). **AI wrote much of this code**, including transfers, the
webhook, notifications, history, reconciliation, logging, their tests and migrations, and drafted these documents.
I set the requirements and the order of work, including design rules I worked out myself.
Before those phases, I wrote the code for the earlier parts (setup, customers, wallets, the migrator and migration 002)
and did most of the setup.

## How correctness was checked
Done by the AI while building:
- Build and tests against real PostgreSQL after each phase.
- Removing safeguards one at a time to confirm that a test fails.
- Forcing overlap in concurrency tests with held row locks, and killing real processes in crash tests.

What I verified myself:
- The full suite passed (126 of 126).
- With seven safeguards removed one at a time, at least one test failed each time. Some safeguards rely on a single
  test.
- Not covered by that removal check: a reused event ID, the deposit notification insert, and disabled discrepancy
  detection. The test suite does have tests in these areas.

## Problems found in AI-generated or existing work
Found by the AI during the work, then fixed:
- A reconciliation snapshot test passed with the snapshot removed; the code comment overstated what it protected.
- No test noticed removal of `SKIP LOCKED` until one was added.
- Default retry settings would have marked every job dead after about 15 seconds of provider outage.
- History entries dated by `now()` could be skipped by pagination.
- In the earlier schema and validation: `TRUNCATE` bypassed the append-only triggers, and a NUL byte caused a 500.
- Stopping `start:all` with SIGTERM left the API running.

Still true: removing `ORDER BY` from the wallet lock query fails no test, although the ordering is intended.

What I found myself: no issues during my review.

## Suggestions I modified or rejected
Changes and additions I asked for:
- One documented command to start the API, worker and simulated provider.
- Tests that demonstrate the five financial invariants.
- A checklist of every requirement in the brief against the file or test that satisfies it.

## Git history
The first setup commit came first. The commits for the ledger schema, transfers, webhook and notifications were created
together after those phases were built, and dated to approximately when each was finished (from file, database and test
run times).

## Time spent (approximate)
| Activity | Hours |
|---|---|
| Reading the brief and design | 6 |
| Setup, customers, wallets | 0.5 |
| Transfers and ledger | 0.5 |
| Webhook | 0.5 |
| Notifications | 0.5 |
| History and performance | 0.5 |
| Reconciliation, security, logging and documentation | 5 |
| My own review and testing | 1 |
| **Total** | **14.5** |
