# Wallet service

Requires Node 20+ and Docker.

```bash
cp .env.example .env
npm install
docker compose up -d --wait
npm run migrate
npm test
npm run dev
```

## Example requests

```bash
curl -X POST localhost:3000/customers -H 'content-type: application/json' \
  -d '{"name":"Ada","email":"ada@example.com"}'
curl -X POST localhost:3000/wallets -H 'content-type: application/json' \
  -d '{"customerId":"<id from above>"}'
curl localhost:3000/wallets/<walletId>/balance
```

Amounts are integers in kobo.

## Transaction history

```bash
curl 'localhost:3000/wallets/<walletId>/transactions?type=debit&limit=20&minAmount=1000'
```

Newest first. Filters: `type` (debit = outgoing, credit = incoming), `transactionType` (transfer, deposit),
`from` (inclusive) and `to` (exclusive) as ISO 8601 with a time zone, `minAmount`, `maxAmount` (kobo, inclusive),
`limit` (1-100, default 20). Pass `nextCursor` back as `cursor`, with the same filters.

## Sample data and performance

`npm run seed` adds 100,000 consistent transactions to `DATABASE_URL`. See [docs/PERFORMANCE.md](docs/PERFORMANCE.md).

## Notification worker

Run `npm run worker` in a second terminal. Take the simulated provider down or up:

```bash
docker compose exec postgres psql -U wallet -d wallet -c 'UPDATE sim_provider_control SET available = false'
```

Jobs that ran out of attempts: `SELECT * FROM notification_jobs WHERE status = 'dead'`.
After fixing the cause, requeue them with
`UPDATE notification_jobs SET status = 'pending', attempts = 0, available_at = now() WHERE status = 'dead'`.

## Simulating a PaymentX deposit

Set `PAYMENTX_WEBHOOK_SECRET` in `.env`, save a payload as `payload.json`:

```json
{"eventId":"evt-001","eventType":"deposit.success","data":{"reference":"DEP-2026-001",
"walletId":"<walletId>","amount":25000,"currency":"NGN","status":"successful"}}
```

```bash
curl -X POST localhost:3000/webhooks/paymentx -H 'content-type: application/json' \
  -H "x-paymentx-signature: $(node scripts/sign-webhook.js payload.json)" \
  --data-binary @payload.json
```

## Reconciliation

```bash
npm run reconcile    # JSON report; exit code 0 consistent, 2 discrepancies, 1 could not run
```

Read-only. It checks each wallet balance against its ledger, that each transaction has a matching debit and credit,
running balances, and that each deposit has a payment event. Wallets open at zero, so the opening balance is always 0.
To see it fail, apply `scripts/fixtures/discrepancy.sql` to a **throwaway** database.

## Logs

The API and worker write one JSON object per line. Every response carries `x-request-id`; send your own to trace a call.
