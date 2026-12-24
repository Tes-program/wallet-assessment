# AI usage reflection

<!-- DRAFT. Fill every [TODO] with your own account and delete this comment before submitting. -->

## Tools and how they helped
I used Claude Code (Anthropic; model Claude Sonnet 5.6). **AI wrote much of this code**, including transfers, the
webhook, notifications, history, reconciliation, logging, their tests and migrations, and drafted these documents.
I set the requirements and the order of work, including [TODO: the design rules you specified yourself].
Before those phases, [TODO: who wrote the setup, customers, wallets, migrator and migration 002, and with what help].

## How correctness was checked
Done by the AI while building:
- Build and tests against real PostgreSQL after each phase.
- Removing safeguards one at a time to confirm that a test fails.
- Forcing overlap in concurrency tests with held row locks, and killing real processes in crash tests.

What I verified myself: [TODO: code you read, commands you ran, safeguards you removed, results you saw].

## Problems found in AI-generated or existing work
Found by the AI during the work, then fixed:
- A reconciliation snapshot test passed with the snapshot removed; the code comment overstated what it protected.
- No test noticed removal of `SKIP LOCKED` until one was added.
- Default retry settings would have marked every job dead after about 15 seconds of provider outage.
- History entries dated by `now()` could be skipped by pagination.
- In the earlier schema and validation: `TRUNCATE` bypassed the append-only triggers, and a NUL byte caused a 500.

Still true: removing `ORDER BY` from the wallet lock query fails no test, although the ordering is intended.

What I found myself: [TODO].

## Suggestions I modified or rejected
[TODO: real examples only. If none, say so.]

## Git history
The first setup commit came first. The commits for the ledger schema, transfers, webhook and notifications were created
together after those phases were built, and dated to approximately when each was finished (from file, database and test
run times).

## Time spent (approximate)
| Activity | Hours |
|---|---|
| Reading the brief and design | [TODO] |
| Setup, customers, wallets | [TODO] |
| Transfers and ledger | [TODO] |
| Webhook | [TODO] |
| Notifications | [TODO] |
| History and performance | [TODO] |
| Reconciliation, security, logging | [TODO] |
| Documentation | [TODO] |
| My own review and testing | [TODO] |
| **Total** | [TODO] |
