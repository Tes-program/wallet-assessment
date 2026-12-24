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
| [Requirements checklist](docs/REQUIREMENTS.md) | Each requirement in the brief and where it is met |
| [API collection](docs/wallet-service.postman_collection.json) | Postman collection; signs webhooks itself |

## Setup
Requires Node 20+, npm and Docker with Compose. Ports 5433 (PostgreSQL) and 3000 (API) must be free.

```bash
cp .env.example .env
npm install
docker compose up -d --wait   # PostgreSQL with databases wallet and wallet_test
npm run migrate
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
and worker.

## Start the API, worker and simulated provider
One command, in its own terminal (Ctrl-C stops both processes):

```bash
npm run start:all
```

The API listens on http://localhost:3000. The simulated notification provider runs inside the worker process.
PaymentX is simulated by signing requests yourself, as below. To run the two processes separately, use
`npm run dev` and `npm run worker`.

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
Run these in order, in a second terminal, from the repository root. Amounts are in kobo.

```bash
RUN=$(date +%s)
post() { curl -s -X POST "localhost:3000$1" -H 'content-type: application/json' -d "$2"; }
field_id() { node -pe "JSON.parse(require('fs').readFileSync(0)).id"; }

CUSTOMER=$(post /customers "{\"name\":\"Ada\",\"email\":\"ada-$RUN@example.com\"}" | field_id)
A=$(post /wallets "{\"customerId\":\"$CUSTOMER\"}" | field_id)
B=$(post /wallets "{\"customerId\":\"$CUSTOMER\"}" | field_id)
curl -s localhost:3000/health; echo
curl -s localhost:3000/wallets/$A; echo
```

### Deposit (simulating PaymentX)
```bash
cat > payload.json <<JSON
{"eventId":"evt-$RUN","eventType":"deposit.success","data":{"reference":"DEP-$RUN",
"walletId":"$A","amount":25000,"currency":"NGN","status":"successful"}}
JSON
curl -s -X POST localhost:3000/webhooks/paymentx -H 'content-type: application/json' \
  -H "x-paymentx-signature: $(node scripts/sign-webhook.js payload.json)" \
  --data-binary @payload.json; echo
```

### Transfer, balance and history
The second, identical transfer returns the original.
```bash
BODY="{\"sourceWalletId\":\"$A\",\"destinationWalletId\":\"$B\",\"amount\":5000,\"reference\":\"TRF-$RUN\"}"
TRANSFER=$(post /transfers "$BODY" | field_id)
post /transfers "$BODY"; echo
curl -s localhost:3000/transfers/$TRANSFER; echo
curl -s localhost:3000/wallets/$A/balance; echo
curl -s "localhost:3000/wallets/$A/transactions?type=debit&limit=20&minAmount=1000"; echo
```

History is newest first. Filters: `type` (debit = outgoing, credit = incoming), `transactionType` (transfer,
deposit), `from` (inclusive) and `to` (exclusive) as ISO 8601 with a time zone, `minAmount`, `maxAmount`
(inclusive), `limit` (1-100, default 20). Pass `nextCursor` back as `cursor` with the same filters.

## Notifications and provider outages
The payment succeeds while the provider is down, and its notifications are delivered after it recovers.
```bash
npm run provider -- down
post /transfers "{\"sourceWalletId\":\"$A\",\"destinationWalletId\":\"$B\",\"amount\":100,\"reference\":\"OUT-$RUN\"}"; echo
sleep 3; npm run provider -- status    # jobs waiting to retry
npm run provider -- up
sleep 15; npm run provider -- status   # delivered
```
Exhausted jobs have status `dead`. After fixing the cause, requeue them with
`UPDATE notification_jobs SET status = 'pending', attempts = 0, available_at = now() WHERE status = 'dead'`.
Logs from the API and worker are one JSON object per line; `x-request-id` identifies a request.

## Seed data
```bash
npm run seed            # 100,000 consistent transactions into DATABASE_URL
```
It adds 1,000 wallets and prints the busiest one. See [Performance](docs/PERFORMANCE.md).

## Reconciliation
```bash
npm run --silent reconcile    # JSON only on stdout; exit code 0 consistent, 2 discrepancies, 1 could not run
```
Read-only. To see it fail, break a **throwaway** database deliberately and run it again (exit code 2):
```bash
docker compose exec -T postgres psql -U wallet -d wallet < scripts/fixtures/discrepancy.sql
npm run --silent reconcile > report.json || echo "exit code $?"
```
This damages the development database for good. Reset it with `docker compose down -v` (deletes all local data).
