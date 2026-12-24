import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { DatabaseService } from '../src/database/database.service';

/** Funds a wallet the way a real deposit would, so the ledger still explains the balance. */
export async function fund(db: DatabaseService, walletId: string, amount: number, at?: string): Promise<void> {
  await db.transaction(async (tx) => {
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO transactions (type, reference, destination_wallet_id, amount)
       VALUES ('deposit', $1, $2, $3) RETURNING id`,
      [`TEST-${randomUUID()}`, walletId, amount],
    );
    await tx.query('INSERT INTO payment_events (event_id, transaction_id) VALUES ($1, $2)', [
      `TEST-${randomUUID()}`,
      rows[0].id,
    ]);
    await tx.query(
      `INSERT INTO ledger_entries (transaction_id, system_account, direction, amount, created_at)
       VALUES ($1, 'PAYMENTX_CLEARING', 'debit', $2, coalesce($3, clock_timestamp()))`,
      [rows[0].id, amount, at],
    );
    const wallet = await tx.query<{ balance: string }>(
      'UPDATE wallets SET balance = balance + $2 WHERE id = $1 RETURNING balance',
      [walletId, amount],
    );
    await tx.query(
      `INSERT INTO ledger_entries (transaction_id, wallet_id, direction, amount, balance_after, created_at)
       VALUES ($1, $2, 'credit', $3, $4, coalesce($5, clock_timestamp()))`,
      [rows[0].id, walletId, amount, wallet.rows[0].balance, at],
    );
  });
}

/** Polls until the condition holds, or fails after five seconds. */
export async function waitFor(condition: () => Promise<boolean>): Promise<void> {
  for (let waited = 0; !(await condition()); waited += 20) {
    if (waited > 5000) throw new Error('Timed out waiting for a condition');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/**
 * Forces requests to overlap: holds the wallet's row lock, starts them all, waits until
 * every one is blocked in PostgreSQL, then releases. Without this, "concurrent" tests
 * can pass simply because the requests happened to run one after another.
 */
export async function raceWhileLocked<T>(walletIds: string[], requests: Array<() => PromiseLike<T>>): Promise<T[]> {
  const holder = new Client({ connectionString: process.env.DATABASE_URL });
  const observer = new Client({ connectionString: process.env.DATABASE_URL });
  await Promise.all([holder.connect(), observer.connect()]);
  try {
    await holder.query('BEGIN');
    await holder.query('SELECT 1 FROM wallets WHERE id = ANY($1::uuid[]) FOR UPDATE', [walletIds]);
    const pending = Promise.all(requests.map((send) => send().then((res) => res)));
    pending.catch(() => {}); // awaited below
    for (let waited = 0; ; waited += 20) {
      const { rows } = await observer.query(
        `SELECT count(*)::int AS blocked FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      );
      if (rows[0].blocked >= requests.length) break;
      if (waited > 3000) throw new Error(`Only ${rows[0].blocked}/${requests.length} requests reached the lock`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await holder.query('ROLLBACK');
    return await pending;
  } finally {
    await Promise.all([holder.end(), observer.end()]);
  }
}
