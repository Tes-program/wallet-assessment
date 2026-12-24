# Transaction history performance

## Method
PostgreSQL 16.16 (Docker on WSL2, 16 CPUs visible to the host), warm cache. 100,000 transactions, 200,000 ledger
entries and 1,000 wallets from `scripts/seed.js`; one busy wallet holds 34,057 entries. The script runs the
application's own SQL with `EXPLAIN (ANALYZE, BUFFERS)` seven times and reports the median execution time.
Full plans: [before](performance/before.txt), [after](performance/after.txt).

```bash
docker compose exec postgres psql -U wallet -d wallet -c 'CREATE DATABASE wallet_perf'
export DATABASE_URL=postgres://wallet:wallet@localhost:5433/wallet_perf
npm run migrate
npm run seed
node scripts/explain-history.js --without-index   # before
node scripts/explain-history.js                   # after
```

## Bottleneck
No index began with `wallet_id`. Every page read the whole `ledger_entries` table (parallel sequential scan),
discarded other wallets' rows and sorted what was left, to return 20 rows. The cost grows with the size of the
whole system, not with the page.

## Change
```sql
CREATE INDEX ledger_entries_wallet_history_idx
  ON ledger_entries (wallet_id, created_at DESC, id DESC) WHERE wallet_id IS NOT NULL;
```
`wallet_id` finds the wallet; `created_at, id` match the sort order and the cursor, so PostgreSQL reads rows
already ordered and stops after 21.

## Results (median execution time; buffers are 8 kB pages touched)
| Case | Before | After | Buffers before | Buffers after |
|---|---|---|---|---|
| A. busiest wallet, first page | 33.083 ms | 1.512 ms | 2571 | 90 |
| B. busiest wallet, debits of at least 1000 | 28.528 ms | 0.248 ms | 2571 | 98 |
| C. busiest wallet, middle of history | 30.192 ms | 0.247 ms | 2542 | 90 |
| D. quietest wallet, first page | 20.896 ms | 0.195 ms | 2571 | 109 |
| E. busiest wallet, filter matching nothing | 23.220 ms | 13.662 ms | 2458 | 2651 |

## What the index does not fix
- **E.** A selective amount filter still reads every entry of the wallet, and touched more buffers than before.
  It grows with that wallet's history. Options: require a date range, or add an index for amount if real
  traffic shows this query is common. Not added: each index slows every money write.
- `type` is also filtered after the index read (B discarded 111 rows). A wallet with almost no debits would
  behave like E.
- A date range is not measured here. It filters on the indexed `created_at`.
- The index is 9 MB against a 19 MB table.
- It is built without `CONCURRENTLY` (the migrator runs each file in a transaction), which blocks writes while
  building. On a large live table it should be built concurrently, outside the migrator.
- These are single-client timings, not a load test.
