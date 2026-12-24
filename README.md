# Wallet service

A wallet and transaction service (NGN, amounts in kobo): deposits from a simulated provider (PaymentX), transfers
between wallets, history, background notifications and reconciliation. NestJS 11, TypeScript, PostgreSQL 16, raw SQL.

## Documentation
| Document | Contents |
|---|---|
| [Architecture](docs/ARCHITECTURE.md) | Structure, ER diagram, ledger, concurrency, idempotency, webhooks, jobs, security, observability |
| [Decision records](docs/DECISIONS.md) | Significant choices and their trade-offs |
| [Performance](docs/PERFORMANCE.md) | History query before and after indexing |
| [Production readiness](docs/PRODUCTION.md) | Scaling, deployment, recovery, monitoring |
| [Known limitations](docs/LIMITATIONS.md) | Assumptions, weaknesses, next priorities |
| [AI usage](docs/AI_USAGE.md) | How AI was used, and time spent |
| [API collection](docs/wallet-service.postman_collection.json) | Postman collection; signs webhooks itself |

## Setup
Requires Node 20+, npm, Docker with Compose.

```bash
cp .env.example .env
npm install
docker compose up -d --wait   # PostgreSQL on localhost:5433, with databases wallet and wallet_test
npm run migrate
npm run dev                   # API on http://localhost:3000
npm run worker                # in a second terminal
```

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | required | Application database |
| `TEST_DATABASE_URL` | required for tests | Must end in `_test` |
| `PAYMENTX_WEBHOOK_SECRET` | required by the API | Shared HMAC secret |
| `PORT` | 3000 | API port |
| `DB_POOL_MAX` | 10 | Connections per process |
| `NOTIFICATION_MAX_ATTEMPTS` | 8 | Then the job is `dead` |
| `NOTIFICATION_LEASE_MS` | 30000 | Claim duration; the provider call times out at half |
| `NOTIFICATION_BACKOFF_MS` | 5000 | First retry delay, doubling |
| `NOTIFICATION_POLL_MS` | 500 | Idle wait |

## Tests
```bash
npm test
```
Builds first, then runs against the real PostgreSQL in `TEST_DATABASE_URL`. Some tests start and kill the built API
and worker. Stop your own `npm run worker` if it points at the test database.

## Endpoints
| Method and path | Success | Errors |
|---|---|---|
| `POST /customers` | 201 | 400, 409 email taken |
| `POST /wallets` | 201 | 400, 404 customer |
| `GET /wallets/:id`, `/balance` | 200 | 400, 404 |
| `POST /transfers` | 201 new, 200 replay | 400, 404, 409 reference reused, 422 funds |
| `GET /transfers/:id` | 200 | 400, 404 |
| `GET /wallets/:id/transactions` | 200 | 400, 404 |
| `POST /webhooks/paymentx` | 200 credited or duplicate | 400, 401, 404, 409, 422 |
| `GET /health` | 200 | 503 database down |

Any endpoint can also answer 413 (body over the limit), 500, or 503 (database busy or unreachable).

## Example requests
```bash
curl -X POST localhost:3000/customers -H 'content-type: application/json' \
  -d '{"name":"Ada","email":"ada@example.com"}'
curl -X POST localhost:3000/wallets -H 'content-type: application/json' \
  -d '{"customerId":"<customerId>"}'
curl localhost:3000/wallets/<walletId>/balance
```

### Deposit (simulating PaymentX)
Save as `payload.json`:
```json
{"eventId":"evt-001","eventType":"deposit.success","data":{"reference":"DEP-2026-001",
"walletId":"<walletId>","amount":25000,"currency":"NGN","status":"successful"}}
```
```bash
curl -X POST localhost:3000/webhooks/paymentx -H 'content-type: application/json' \
  -H "x-paymentx-signature: $(node scripts/sign-webhook.js payload.json)" \
  --data-binary @payload.json
```

### Transfer and history
```bash
curl -X POST localhost:3000/transfers -H 'content-type: application/json' \
  -d '{"sourceWalletId":"<a>","destinationWalletId":"<b>","amount":5000,"reference":"TRF-2026-00001"}'
curl 'localhost:3000/wallets/<a>/transactions?type=debit&limit=20&minAmount=1000'
```
History is newest first. Filters: `type` (debit = outgoing, credit = incoming), `transactionType` (transfer,
deposit), `from` (inclusive) and `to` (exclusive) as ISO 8601 with a time zone, `minAmount`, `maxAmount`
(inclusive), `limit` (1-100, default 20). Pass `nextCursor` back as `cursor` with the same filters.

## Seed data
```bash
npm run seed            # 100,000 consistent transactions into DATABASE_URL (migrate first)
```
It adds about 1,000 wallets and prints the busiest one. See [Performance](docs/PERFORMANCE.md).

## Notifications
The simulated provider records what it accepts in `sim_provider_notifications`. Take it down or bring it back:
```bash
docker compose exec postgres psql -U wallet -d wallet -c 'UPDATE sim_provider_control SET available = false'
```
Exhausted jobs: `SELECT * FROM notification_jobs WHERE status = 'dead'`. After fixing the cause:
`UPDATE notification_jobs SET status = 'pending', attempts = 0, available_at = now() WHERE status = 'dead'`.

## Reconciliation
```bash
npm run --silent reconcile    # JSON only on stdout; exit code 0 consistent, 2 discrepancies, 1 could not run
```
Read-only. To see it fail, apply `scripts/fixtures/discrepancy.sql` to a **throwaway** database:
```bash
docker compose exec -T postgres psql -U wallet -d wallet < scripts/fixtures/discrepancy.sql
```
(That changes your development database for good; recreate it afterwards with `docker compose down -v`.)
