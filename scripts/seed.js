// Generates consistent sample data: npm run seed -- [transactions] (default 100000).
// Writes to DATABASE_URL, which must already be migrated. Each run adds new wallets.
require('dotenv/config');
const { randomUUID } = require('node:crypto');
const { Client } = require('pg');

const TRANSACTIONS = Number(process.argv[2] ?? 100_000);
const WALLETS = 1_000;
const HOT_SHARE = 0.4; // one merchant-like wallet is on this share of transfers
const DEPOSIT_SHARE = 0.15;
const BATCH = 5_000;

// Small seeded generator (mulberry32), so that runs have the same shape.
let state = 42;
const random = () => {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const int = (min, max) => min + Math.floor(random() * (max - min + 1));

/** Bulk insert: one array parameter per column. */
async function insert(db, table, columns, rows) {
  const names = Object.keys(columns);
  const arrays = names.map((_, i) => rows.map((row) => row[i]));
  const casts = names.map((name, i) => `$${i + 1}::${columns[name]}[]`);
  await db.query(`INSERT INTO ${table} (${names}) SELECT * FROM unnest(${casts})`, arrays);
}

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('Refusing to seed a production environment');
  if (!Number.isInteger(TRANSACTIONS) || TRANSACTIONS < 1) throw new Error('Give a positive number of transactions');
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  const run = randomUUID().slice(0, 8);
  await db.query('BEGIN');

  const customers = Array.from({ length: WALLETS }, (_, i) => [randomUUID(), `Seed ${i}`, `seed-${run}-${i}@example.com`]);
  await insert(db, 'customers', { id: 'uuid', name: 'text', email: 'text' }, customers);
  const wallets = customers.map(([customerId]) => [randomUUID(), customerId]);
  await insert(db, 'wallets', { id: 'uuid', customer_id: 'uuid' }, wallets);
  const ids = wallets.map(([id]) => id);
  const hot = ids[0];
  const balances = new Map(ids.map((id) => [id, 0]));

  const start = Date.now() - 365 * 24 * 3600 * 1000;
  const step = (364 * 24 * 3600 * 1000) / TRANSACTIONS;
  let batch;
  const reset = () => (batch = { transactions: [], entries: [], events: [], jobs: [] });
  const flush = async () => {
    await insert(db, 'transactions', {
      id: 'uuid', type: 'text', reference: 'text', source_wallet_id: 'uuid',
      destination_wallet_id: 'uuid', amount: 'bigint', created_at: 'timestamptz',
    }, batch.transactions);
    await insert(db, 'ledger_entries', {
      transaction_id: 'uuid', wallet_id: 'uuid', system_account: 'text', direction: 'text',
      amount: 'bigint', balance_after: 'bigint', created_at: 'timestamptz',
    }, batch.entries);
    await insert(db, 'payment_events', { event_id: 'text', transaction_id: 'uuid', created_at: 'timestamptz' }, batch.events);
    await insert(db, 'notification_jobs', {
      transaction_id: 'uuid', wallet_id: 'uuid', status: 'text', created_at: 'timestamptz', delivered_at: 'timestamptz',
    }, batch.jobs);
    reset();
  };
  reset();

  for (let n = 0; n < TRANSACTIONS; n++) {
    const id = randomUUID();
    const at = new Date(start + n * step).toISOString();
    let source = null;
    let destination = ids[int(0, WALLETS - 1)];
    let amount;
    if (random() >= DEPOSIT_SHARE) {
      source = ids[int(1, WALLETS - 1)];
      if (random() < HOT_SHARE) {
        // Mostly customers paying the merchant, sometimes a payout from it.
        if (random() < 0.8) destination = hot;
        else [source, destination] = [hot, source];
      }
      while (destination === source) destination = ids[int(0, WALLETS - 1)];
      const available = balances.get(source);
      if (available < 100) {
        destination = source; // cannot afford a transfer yet: fund it instead
        source = null;
      } else {
        amount = int(100, Math.min(available, 500_000));
      }
    }
    const type = source ? 'transfer' : 'deposit';
    amount ??= int(10_000, 2_000_000);

    batch.transactions.push([id, type, `SEED-${run}-${n}`, source, destination, amount, at]);
    if (source) {
      balances.set(source, balances.get(source) - amount);
      batch.entries.push([id, source, null, 'debit', amount, balances.get(source), at]);
      batch.jobs.push([id, source, 'delivered', at, at]);
    } else {
      batch.entries.push([id, null, 'PAYMENTX_CLEARING', 'debit', amount, null, at]);
      batch.events.push([`seed-evt-${run}-${n}`, id, at]);
    }
    balances.set(destination, balances.get(destination) + amount);
    batch.entries.push([id, destination, null, 'credit', amount, balances.get(destination), at]);
    batch.jobs.push([id, destination, 'delivered', at, at]);
    if (batch.transactions.length === BATCH) await flush();
  }
  await flush();

  await db.query(
    `UPDATE wallets w SET balance = v.balance, updated_at = now()
     FROM unnest($1::uuid[], $2::bigint[]) AS v(id, balance) WHERE w.id = v.id`,
    [ids, ids.map((id) => balances.get(id))],
  );
  await db.query('COMMIT');
  await db.query('ANALYZE');
  console.log(`Seeded ${TRANSACTIONS} transactions across ${WALLETS} wallets. Busiest wallet: ${hot}`);
  await db.end();
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
