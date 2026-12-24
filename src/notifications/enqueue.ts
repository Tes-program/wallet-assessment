import { PoolClient } from 'pg';

/**
 * One job per wallet the transaction touched. Must be called with the money's own
 * transaction, after the ledger entries exist: both commit, or neither does.
 */
export async function enqueueNotifications(tx: PoolClient, transactionId: string): Promise<void> {
  await tx.query(
    `INSERT INTO notification_jobs (transaction_id, wallet_id)
     SELECT transaction_id, wallet_id FROM ledger_entries WHERE transaction_id = $1 AND wallet_id IS NOT NULL`,
    [transactionId],
  );
}
