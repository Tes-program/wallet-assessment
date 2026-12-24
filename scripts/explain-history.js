// EXPLAIN (ANALYZE, BUFFERS) for the history endpoint's own SQL. Run `npm run build` first.
//   node scripts/explain-history.js                  current schema
//   node scripts/explain-history.js --without-index  drops the history index inside a rolled-back transaction
require('dotenv/config');
const { Client } = require('pg');
const { buildHistoryQuery } = require('../dist/wallets/history.query');

const RUNS = 7;

async function main() {
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  const busiest = async (order) =>
    (await db.query(`SELECT wallet_id AS id, count(*)::int AS entries FROM ledger_entries
                     WHERE wallet_id IS NOT NULL GROUP BY 1 ORDER BY 2 ${order}, 1 LIMIT 1`)).rows[0];
  const hot = await busiest('DESC');
  const quiet = await busiest('ASC');
  const middle = (await db.query(
    `SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at, id
     FROM ledger_entries WHERE wallet_id = $1 ORDER BY created_at DESC, id DESC OFFSET $2 LIMIT 1`,
    [hot.id, Math.floor(hot.entries / 2)],
  )).rows[0];
  const total = (await db.query('SELECT count(*)::int AS n FROM ledger_entries')).rows[0].n;
  console.log(`ledger_entries: ${total}; busiest wallet: ${hot.entries}; quietest wallet: ${quiet.entries}`);

  const cases = [
    ['A. busiest wallet, first page', hot.id, { limit: 20 }, null],
    ['B. busiest wallet, debits of at least 1000 (the brief example)', hot.id, { limit: 20, type: 'debit', minAmount: 1000 }, null],
    ['C. busiest wallet, page from the middle of its history', hot.id, { limit: 20 }, middle],
    ['D. quietest wallet, first page', quiet.id, { limit: 20 }, null],
    ['E. busiest wallet, a filter that matches nothing', hot.id, { limit: 20, minAmount: 1_000_000_000 }, null],
  ];

  if (process.argv.includes('--without-index')) {
    await db.query('BEGIN');
    await db.query('DROP INDEX IF EXISTS ledger_entries_wallet_history_idx');
  }
  for (const [name, walletId, filters, after] of cases) {
    const { sql, params } = buildHistoryQuery(walletId, filters, after);
    const times = [];
    let plan;
    for (let i = 0; i < RUNS; i++) {
      const { rows } = await db.query(`EXPLAIN (ANALYZE, BUFFERS) ${sql}`, params);
      plan = rows.map((r) => r['QUERY PLAN']).join('\n');
      times.push(Number(/Execution Time: ([\d.]+) ms/.exec(plan)[1]));
    }
    times.sort((a, b) => a - b);
    console.log(`\n=== ${name}\nmedian execution of ${RUNS} runs: ${times[(RUNS - 1) / 2]} ms\n${plan}`);
  }
  await db.end(); // an open transaction is rolled back here
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
