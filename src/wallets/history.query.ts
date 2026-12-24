import { HistoryQueryDto } from './history-query.dto';

/** Position of the last row on a page. `at` keeps PostgreSQL's microseconds, which a JS Date would drop. */
export interface Cursor {
  at: string;
  id: string;
}

export const encodeCursor = ({ at, id }: Cursor): string => Buffer.from(`${at}|${id}`).toString('base64url');

/** Returns null for anything we did not produce, so bad input never reaches PostgreSQL. */
export function decodeCursor(text: string): Cursor | null {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z)\|([1-9]\d{0,17})$/.exec(
    Buffer.from(text, 'base64url').toString('utf8'),
  );
  if (!match) return null;
  const [, at, id] = match;
  const date = new Date(at);
  // Rejects impossible dates such as 30 February, which Date would silently roll over.
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 19) !== at.slice(0, 19)) return null;
  return { at, id };
}

/**
 * Keyset pagination: "rows older than the last one you saw", never OFFSET.
 * Also used by scripts/explain-history.js, so the measured SQL is the served SQL.
 */
export function buildHistoryQuery(walletId: string, filters: HistoryQueryDto, after: Cursor | null) {
  const params: unknown[] = [walletId];
  const param = (value: unknown) => `$${params.push(value)}`;
  const where = ['l.wallet_id = $1'];

  if (filters.type) where.push(`l.direction = ${param(filters.type)}`);
  if (filters.transactionType) where.push(`t.type = ${param(filters.transactionType)}`);
  if (filters.from) where.push(`l.created_at >= ${param(filters.from)}::timestamptz`);
  if (filters.to) where.push(`l.created_at < ${param(filters.to)}::timestamptz`);
  if (filters.minAmount) where.push(`l.amount >= ${param(filters.minAmount)}`);
  if (filters.maxAmount) where.push(`l.amount <= ${param(filters.maxAmount)}`);
  if (after) where.push(`(l.created_at, l.id) < (${param(after.at)}::timestamptz, ${param(after.id)}::bigint)`);

  // One row more than asked for tells us whether there is another page.
  const sql = `
    SELECT l.id, l.transaction_id, l.direction, l.amount, l.balance_after,
           to_char(l.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at,
           t.type AS transaction_type, t.reference, t.source_wallet_id, t.destination_wallet_id
    FROM ledger_entries l
    JOIN transactions t ON t.id = l.transaction_id
    WHERE ${where.join(' AND ')}
    ORDER BY l.created_at DESC, l.id DESC
    LIMIT ${param(filters.limit + 1)}`;
  return { sql, params };
}
