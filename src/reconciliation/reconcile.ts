import { ClientBase } from 'pg';
import { toKobo } from '../common/money';

const SIGNED = `CASE l.direction WHEN 'credit' THEN l.amount ELSE -l.amount END`;

/** Balance per ledger, split by where the money came from. Wallets always open at zero. */
const WALLETS = `
  SELECT w.id, w.balance,
         coalesce(sum(${SIGNED}), 0) AS expected,
         coalesce(sum(l.amount) FILTER (WHERE t.type = 'deposit' AND l.direction = 'credit'), 0) AS deposits,
         coalesce(sum(l.amount) FILTER (WHERE t.type = 'transfer' AND l.direction = 'credit'), 0) AS transfers_in,
         coalesce(sum(l.amount) FILTER (WHERE t.type = 'transfer' AND l.direction = 'debit'), 0) AS transfers_out
  FROM wallets w
  LEFT JOIN ledger_entries l ON l.wallet_id = w.id
  LEFT JOIN transactions t ON t.id = l.transaction_id
  GROUP BY w.id
  HAVING w.balance <> coalesce(sum(${SIGNED}), 0)
  ORDER BY w.id`;

/** Every transaction needs exactly one matching debit and one matching credit. */
const TRANSACTIONS = `
  SELECT t.id, t.type, count(l.id)::int AS entries,
         count(*) FILTER (WHERE l.direction = 'debit' AND l.amount = t.amount AND
           CASE t.type WHEN 'transfer' THEN l.wallet_id = t.source_wallet_id
                       ELSE l.system_account = 'PAYMENTX_CLEARING' END)::int AS debits,
         count(*) FILTER (WHERE l.direction = 'credit' AND l.amount = t.amount
           AND l.wallet_id = t.destination_wallet_id)::int AS credits,
         t.type = 'deposit' AND NOT EXISTS (SELECT 1 FROM payment_events e WHERE e.transaction_id = t.id) AS no_event
  FROM transactions t
  LEFT JOIN ledger_entries l ON l.transaction_id = t.id
  GROUP BY t.id
  ORDER BY t.id`;

const BROKEN_TRANSACTIONS = `SELECT * FROM (${TRANSACTIONS}) x WHERE entries <> 2 OR debits <> 1 OR credits <> 1 OR no_event`;

/** The first entry per wallet whose balance_after disagrees with the sum of entries up to it. */
const RUNNING_BALANCES = `
  SELECT DISTINCT ON (wallet_id) wallet_id, transaction_id, balance_after, running
  FROM (SELECT l.id, l.wallet_id, l.transaction_id, l.balance_after,
               sum(${SIGNED}) OVER (PARTITION BY l.wallet_id ORDER BY l.id) AS running
        FROM ledger_entries l WHERE l.wallet_id IS NOT NULL) x
  WHERE balance_after <> running
  ORDER BY wallet_id, id`;

const TOTALS = `
  SELECT (SELECT count(*) FROM wallets)::int AS wallets,
         (SELECT count(*) FROM transactions)::int AS transactions,
         (SELECT coalesce(sum(balance), 0) FROM wallets) AS wallet_balances,
         (SELECT coalesce(sum(amount), 0) FROM transactions WHERE type = 'deposit') AS deposits,
         (SELECT coalesce(sum(amount), 0) FROM transactions WHERE type = 'transfer') AS transfers`;

/**
 * Reports inconsistencies and changes nothing. REPEATABLE READ gives every query the
 * same snapshot, so the totals and all the findings describe one moment.
 */
export async function reconcile(client: ClientBase) {
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    const totals = (await client.query(TOTALS)).rows[0];
    const wallets = (await client.query(WALLETS)).rows;
    const transactions = (await client.query(BROKEN_TRANSACTIONS)).rows;
    const running = (await client.query(RUNNING_BALANCES)).rows;

    const report = {
      status: wallets.length || transactions.length || running.length ? 'discrepancy' : 'ok',
      checked: { wallets: totals.wallets as number, transactions: totals.transactions as number },
      totals: {
        openingBalances: 0,
        externalDeposits: toKobo(totals.deposits),
        internalTransfers: toKobo(totals.transfers), // moves money between wallets; nets to zero
        walletBalances: toKobo(totals.wallet_balances),
      },
      wallets: wallets.map((w) => ({
        walletId: w.id as string,
        recordedBalance: toKobo(w.balance),
        expectedBalance: toKobo(w.expected),
        difference: toKobo(w.balance) - toKobo(w.expected),
        status: 'discrepancy',
        ledger: {
          openingBalance: 0,
          externalDeposits: toKobo(w.deposits),
          transfersIn: toKobo(w.transfers_in),
          transfersOut: toKobo(w.transfers_out),
        },
      })),
      transactions: transactions.map((t) => ({
        transactionId: t.id as string,
        type: t.type as string,
        problems: [
          t.debits !== 1 && 'missing or wrong debit entry',
          t.credits !== 1 && 'missing or wrong credit entry',
          t.entries !== 2 && `has ${t.entries} ledger entries instead of 2`,
          t.no_event && 'deposit has no payment event',
        ].filter(Boolean) as string[],
      })),
      runningBalances: running.map((r) => ({
        walletId: r.wallet_id as string,
        firstBadTransactionId: r.transaction_id as string,
        recordedBalanceAfter: toKobo(r.balance_after),
        expectedBalanceAfter: toKobo(r.running),
      })),
    };
    return report;
  } finally {
    await client.query('ROLLBACK');
  }
}
