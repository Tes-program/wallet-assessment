import { Injectable, Logger } from '@nestjs/common';
import { PoolClient } from 'pg';
import { toKobo } from '../common/money';
import { required } from '../config';
import { DatabaseService } from '../database/database.service';
import { isPgError, PG_UNIQUE_VIOLATION } from '../database/pg-errors';
import { enqueueNotifications } from '../notifications/enqueue';
import { Deposit, parseDeposit, Rejection } from './parse-deposit';
import { isValidSignature } from './signature';

export interface WebhookResult {
  httpStatus: number;
  outcome: 'credited' | 'duplicate' | 'conflict' | 'rejected';
  message: string;
  transactionId?: string;
}

interface DepositRow {
  id: string;
  reference: string;
  destination_wallet_id: string;
  amount: string;
}

const DEPOSIT_COLUMNS = 't.id, t.reference, t.destination_wallet_id, t.amount';

@Injectable()
export class WebhooksService {
  private readonly logger = new Logger(WebhooksService.name);
  private readonly secret = required('PAYMENTX_WEBHOOK_SECRET');

  constructor(private readonly db: DatabaseService) {}

  isAuthentic(body: Buffer, signature: string | undefined): boolean {
    return isValidSignature(body, signature, this.secret);
  }

  /** Handles a delivery whose signature has already been verified. */
  async handle(body: Buffer): Promise<WebhookResult> {
    // Committed on its own, so that the delivery stays traceable even if we crash next.
    const { rows } = await this.db.query<{ id: string }>(
      'INSERT INTO webhook_deliveries (body) VALUES ($1) RETURNING id',
      [body],
    );
    const deliveryId = rows[0].id;

    try {
      const deposit = parseDeposit(body);
      if (deposit instanceof Rejection) {
        const result: WebhookResult = { httpStatus: deposit.status, outcome: 'rejected', message: deposit.reason };
        await this.record(this.db, deliveryId, result);
        return this.logged(deliveryId, result);
      }
      return this.logged(deliveryId, await this.apply(deliveryId, deposit), deposit);
    } catch (err) {
      await this.db
        .query(`UPDATE webhook_deliveries SET outcome = 'failed' WHERE id = $1`, [deliveryId])
        .catch(() => this.logger.error(`Could not mark delivery ${deliveryId} as failed`));
      throw err;
    }
  }

  /** Called only once the outcome is committed. */
  private logged(deliveryId: string, result: WebhookResult, deposit?: Deposit): WebhookResult {
    const { outcome, message: reason, transactionId } = result;
    const ids = { eventId: deposit?.eventId, reference: deposit?.reference, transactionId };
    this.logger.log({ event: 'webhook', deliveryId, outcome, reason, ...ids });
    return result;
  }

  /**
   * A concurrent delivery can insert the same reference or event id between our
   * lookup and our insert. The unique index rejects us; running again from the
   * start then finds the winner's rows and classifies against them.
   */
  private async apply(deliveryId: string, deposit: Deposit): Promise<WebhookResult> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.db.transaction(async (tx) => {
          const result = await this.creditOnce(tx, deposit);
          await this.record(tx, deliveryId, result, deposit);
          return result;
        });
      } catch (err) {
        if (attempt >= 3 || !isPgError(err, PG_UNIQUE_VIOLATION)) throw err;
      }
    }
  }

  private async creditOnce(tx: PoolClient, deposit: Deposit): Promise<WebhookResult> {
    const { eventId, reference, walletId, amount } = deposit;
    const sameDetails = (row: DepositRow) =>
      row.reference === reference && row.destination_wallet_id === walletId && toKobo(row.amount) === amount;
    const duplicate = (row: DepositRow): WebhookResult => ({
      httpStatus: 200,
      outcome: 'duplicate',
      message: 'Deposit already processed',
      transactionId: row.id,
    });
    const conflict = (message: string): WebhookResult => ({ httpStatus: 409, outcome: 'conflict', message });

    const byEvent = await tx.query<DepositRow>(
      `SELECT ${DEPOSIT_COLUMNS} FROM payment_events e JOIN transactions t ON t.id = e.transaction_id
       WHERE e.event_id = $1`,
      [eventId],
    );
    if (byEvent.rows[0]) {
      return sameDetails(byEvent.rows[0])
        ? duplicate(byEvent.rows[0])
        : conflict('Event id already used for different deposit details');
    }

    const byReference = await tx.query<DepositRow>(
      `SELECT ${DEPOSIT_COLUMNS} FROM transactions t WHERE t.type = 'deposit' AND t.reference = $1`,
      [reference],
    );
    if (byReference.rows[0]) {
      if (!sameDetails(byReference.rows[0])) return conflict('Reference already processed with different details');
      // A new event id for a known deposit: claim it, so it cannot later mean something else.
      await this.claimEvent(tx, eventId, byReference.rows[0].id);
      return duplicate(byReference.rows[0]);
    }

    const wallet = await tx.query<{ balance: string }>(
      'SELECT balance FROM wallets WHERE id = $1 FOR NO KEY UPDATE',
      [walletId],
    );
    if (!wallet.rows[0]) return { httpStatus: 404, outcome: 'rejected', message: 'Wallet not found' };
    if (!Number.isSafeInteger(toKobo(wallet.rows[0].balance) + amount)) {
      return { httpStatus: 422, outcome: 'rejected', message: 'Wallet balance limit exceeded' };
    }

    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO transactions (type, reference, destination_wallet_id, amount)
       VALUES ('deposit', $1, $2, $3) RETURNING id`,
      [reference, walletId, amount],
    );
    const transactionId = inserted.rows[0].id;
    await this.claimEvent(tx, eventId, transactionId);

    // The money enters from the clearing account: what PaymentX owes us.
    await tx.query(
      `INSERT INTO ledger_entries (transaction_id, system_account, direction, amount)
       VALUES ($1, 'PAYMENTX_CLEARING', 'debit', $2)`,
      [transactionId, amount],
    );
    const updated = await tx.query<{ balance: string }>(
      'UPDATE wallets SET balance = balance + $2, updated_at = now() WHERE id = $1 RETURNING balance',
      [walletId, amount],
    );
    await tx.query(
      `INSERT INTO ledger_entries (transaction_id, wallet_id, direction, amount, balance_after)
       VALUES ($1, $2, 'credit', $3, $4)`,
      [transactionId, walletId, amount, updated.rows[0].balance],
    );
    await enqueueNotifications(tx, transactionId);
    return { httpStatus: 200, outcome: 'credited', message: 'Deposit credited', transactionId };
  }

  private async claimEvent(tx: PoolClient, eventId: string, transactionId: string) {
    await tx.query('INSERT INTO payment_events (event_id, transaction_id) VALUES ($1, $2)', [eventId, transactionId]);
  }

  private async record(
    db: { query(sql: string, params: unknown[]): Promise<unknown> },
    deliveryId: string,
    result: WebhookResult,
    deposit?: Deposit,
  ) {
    await db.query(
      `UPDATE webhook_deliveries
       SET outcome = $2, detail = $3, event_id = $4, reference = $5, transaction_id = $6 WHERE id = $1`,
      [
        deliveryId,
        result.outcome,
        result.message,
        deposit?.eventId ?? null,
        deposit?.reference ?? null,
        result.transactionId ?? null,
      ],
    );
  }
}
