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
