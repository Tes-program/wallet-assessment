# Requirements checklist

Checked against the assessment brief. **Met**, **Partial** or **Missing**. Test names are files in `test/`.

## Task 1: Database and wallets
| Requirement | Status | Where |
|---|---|---|
| Schema for customers, wallets, transactions, ledger, payment events, background jobs | Met | `migrations/001`-`006` |
| Unique wallet id, existing customer, zero start, several per customer | Met | `001`; `wallets.spec.ts` |
| NGN only, exact minor units | Met | `001` (`bigint`, `CHECK currency`), `src/common/money.ts` |
| Balances never negative | Met | `001` `CHECK`; `wallets.spec.ts`, `invariants.spec.ts` |
| Keys, constraints, indexes, types, migrations | Met | `migrations/`, `src/database/migrator.ts` |
| Financial records not deleted or silently modified | Met for the application | Triggers in `001`-`004`. A database owner can disable them, and wallet balances are updatable by SQL |
| ER diagram or explanation | Met | [ARCHITECTURE.md](ARCHITECTURE.md#database-design) |

## Required endpoints
| Endpoint | Status | Where | Test |
|---|---|---|---|
| `POST /customers` | Met | `src/customers/` | `wallets.spec.ts` |
| `POST /wallets`, `GET /wallets/:id`, `GET /wallets/:id/balance` | Met | `src/wallets/` | `wallets.spec.ts` |
| `POST /transfers`, `GET /transfers/:id` | Met | `src/transfers/` | `transfers.spec.ts` |
| `GET /wallets/:id/transactions` | Met | `src/wallets/` | `history.spec.ts` |
| `POST /webhooks/paymentx` | Met | `src/webhooks/` | `webhooks.spec.ts` |

## Task 2: Transfers and ledger
| Requirement | Status | Where |
|---|---|---|
| Validate wallets, positive integers, funds; reject self-transfers | Met | DTO and service; `transfers.spec.ts` |
| Equal debit and credit, transaction record, ledger entries, atomic | Met | `transfers.service.ts`; `transfers.spec.ts` |
| Idempotent by reference per source wallet; conflicting reuse rejected | Met | unique index in `002`; `transfers.spec.ts` |
| History sufficient to explain each balance; trade-off explained | Met | `balance_after`; [DECISIONS.md](DECISIONS.md) 1 |
| Timeout then retry: original returned | Met, simulated | The test discards the first response; no real network timeout |
| Two 7,000 transfers from 10,000: one succeeds | Met | `transfers.spec.ts` (forced overlap) |
| Concurrent identical requests: one transfer | Met | `transfers.spec.ts` |
| Failure between debit and credit: nothing partial | Met | `transfers.spec.ts` (database trigger) |
| Opposite transfers: consistent, contention or deadlock handled | Met | `transfers.spec.ts`, including a forced deadlock retry |

## Task 3: History and performance
| Requirement | Status | Where |
|---|---|---|
| Pagination, deterministic order | Met | keyset; `history.spec.ts` |
| Filter by type, date range, min and max amount | Met | `history.spec.ts` |
| Incoming and outgoing distinguished | Met | `direction` in each item |
| Input and page limits | Met | `history-query.dto.ts` |
| Script generating 100,000+ consistent records | Met | `scripts/seed.js`. Realism is limited: even spread over time, one busy wallet |
| Plan inspected, bottleneck, optimisation, before and after, findings | Met | [PERFORMANCE.md](PERFORMANCE.md), `migrations/006` |

## Task 4: PaymentX webhook
| Requirement | Status | Where |
|---|---|---|
| HMAC-SHA256 over raw body; secret from environment; signing utility | Met | `signature.ts`, `scripts/sign-webhook.js` |
| Reject unauthenticated or invalid; only successful deposits credit | Met | `webhooks.spec.ts` |
| Validate amount and currency | Met | `parse-deposit.ts` |
| No double credit: repeats, concurrency, different event ids | Met | unique indexes in `003`; `webhooks.spec.ts` |
| Conflicting details rejected without credit | Met | 409. A changed currency or status gives 422 |
| Transaction and ledger atomic with the credit | Met | `webhooks.service.ts` |
| Outcomes traceable | Met | `webhook_deliveries`. Bad signatures are logged, not stored |
| Invalid signature, missing wallet, crash during processing, retry after success | Met | `webhooks.spec.ts` (the crash test kills the process) |

## Task 5: Background jobs
| Requirement | Status | Where |
|---|---|---|
| Notify both wallets after a transfer, receiver after a deposit | Met | `notifications.spec.ts` |
| Delivery does not delay requests | Met | separate worker, `src/worker.ts` |
| Only committed transactions; none silently lost | Met | outbox, `enqueue.ts` |
| Money succeeds during provider outage | Met | `notifications.spec.ts` |
| Configurable retries; exhausted jobs identifiable | Met | `NOTIFICATION_MAX_ATTEMPTS`, status `dead` |
| Stable ids, multiple workers, repeats never touch balances | Met | job id; `SKIP LOCKED` and leases |
| Simulated provider: accepts, fails, recovers, deduplicates | Met | `simulated-provider.ts`, `npm run provider` |
| Scenario: money succeeds but publishing the job fails | Met by design, **differs from the wording** | The job is written with the money, so this state cannot exist. The test shows both roll back |
| Scenarios: worker crash; crash after acceptance; competing workers; repeated failure | Met | `notifications.spec.ts` |
| Delivery guarantees and failure windows explained | Met | [ARCHITECTURE.md](ARCHITECTURE.md#background-processing) |

## Task 6: Reconciliation
| Requirement | Status | Where |
|---|---|---|
| Read-only; expected against recorded balances | Met | `reconcile.ts`; `reconciliation.spec.ts` |
| Missing or inconsistent records, unbalanced transfers | Met | same |
| Distinguish opening balances, deposits, transfers | **Partial** | Deposits and transfers are split out. Opening balance is reported as a constant 0, because wallets start at zero and no such record type exists |
| Report without modifying balances | Met | read-only transaction |
| Fixture introducing a discrepancy | Met | `reconciliation.spec.ts`, `scripts/fixtures/discrepancy.sql` |

## Task 7: Security and errors
| Requirement | Status | Where |
|---|---|---|
| Input validation, financial values | Met | DTOs; `operations.spec.ts`, `transfers.spec.ts` |
| SQL injection prevention | Met | parameterised queries; `history.spec.ts`, `operations.spec.ts` |
| Secrets and configuration | Met | environment, `.env.example`, `.gitignore` |
| Signature verification | Met | `signature.ts` |
| Status codes, controlled errors, business against system failures | Met | `all-exceptions.filter.ts` |
| Request and page limits | Met | `app.setup.ts`, history DTO. No rate limiting |
| No sensitive data in logs | Met, with a caveat | `operations.spec.ts`; database error messages could quote a value |
| Document where authorisation and ownership are enforced | Met | [ARCHITECTURE.md](ARCHITECTURE.md#authentication-and-authorisation-not-implemented) (not implemented, as the brief allows) |

## Task 8: Observability
| Requirement | Status | Where |
|---|---|---|
| Structured logging, request ids | Met | `json-logger.ts`, `request-context.ts`. Worker lines carry transaction ids, not the request id |
| Traceable transaction references | Met | transfer and webhook log lines |
| Log unexpected application and job failures | Met | exception filter, worker |
| Health check for application and database | Met | `GET /health`. It does not check the worker |
| Metrics and alerts described | Met | [ARCHITECTURE.md](ARCHITECTURE.md#metrics-and-alerts-to-add-before-production) |

## Task 9: Tests (real PostgreSQL)
| Requirement | Status | Where |
|---|---|---|
| Functional: creation, transfers, deposits, funds, amounts, missing wallets, self-transfer, history, signatures | Met | `wallets`, `transfers`, `webhooks`, `history` specs |
| Reliability: duplicate, concurrent, conflicting, rollback, duplicate webhooks, shared reference | Met | `transfers`, `webhooks` specs |
| Retries, provider failure and recovery | Met | `notifications.spec.ts` |
| Detection of inconsistencies | Met | `reconciliation.spec.ts` |
| Invariant: balances never negative | Met | `invariants.spec.ts` 1 |
| Invariant: transfers neither create nor destroy funds | Met | `invariants.spec.ts` 2 |
| Invariant: every transfer has balanced entries | Met | `invariants.spec.ts` 3 |
| Invariant: a deposit raises total balances exactly once | Met | `invariants.spec.ts` 4 |
| Invariant: failures leave no partial records | Met | `invariants.spec.ts` 5 |

## Task 10 and sections 3-5: Documentation and submission
| Requirement | Status | Where |
|---|---|---|
| Setup: prerequisites, variables, migrations, seed, API and worker, tests, examples | Met | [README](../README.md) |
| Architecture topics and optimisation findings | Met | [ARCHITECTURE.md](ARCHITECTURE.md) |
| Seven production-readiness questions | Met, untested | [PRODUCTION.md](PRODUCTION.md); no load test or deployment |
| At least three decision records | Met | [DECISIONS.md](DECISIONS.md) (five) |
| Known limitations | Met | [LIMITATIONS.md](LIMITATIONS.md) |
| PostgreSQL, separation of concerns, local run, simulated services, Compose | Met | repository |
| Migrations, seed, performance scripts, tests, API collection, sample environment | Met | repository, `.env.example` |
| One way to start API, worker and simulated provider | Met | `npm run start:all`, [README](../README.md#start-the-api-worker-and-simulated-provider); the provider runs inside the worker |
| README steps work from a fresh clone | Met | Run on 2026-12-24 on the same machine, with the database moved to port 5544 |
| No committed credentials | Met | `.env` is ignored |
| Git history reflects the process | **Partial** | See the note in [AI_USAGE.md](AI_USAGE.md): early commits were made afterwards |
| AI usage reflection | Met | [AI_USAGE.md](AI_USAGE.md) |
| Approximate time breakdown | Met | Table in [AI_USAGE.md](AI_USAGE.md) |
| 12-hour timebox | **Over** | About 14.5 hours, from the time breakdown |
| Submitted Git repository | Met | https://github.com/Tes-program/wallet-assessment |
