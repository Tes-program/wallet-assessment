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
