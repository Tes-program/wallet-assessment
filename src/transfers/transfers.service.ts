import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PoolClient } from 'pg';
import { toKobo } from '../common/money';
import { DatabaseService } from '../database/database.service';
import { enqueueNotifications } from '../notifications/enqueue';
import { CreateTransferDto } from './create-transfer.dto';

interface TransferRow {
  id: string;
  reference: string;
  source_wallet_id: string;
  destination_wallet_id: string;
  amount: string;
  created_at: Date;
}

const COLUMNS = 'id, reference, source_wallet_id, destination_wallet_id, amount, created_at';

const toTransfer = (row: TransferRow) => ({
  id: row.id,
  reference: row.reference,
  sourceWalletId: row.source_wallet_id,
  destinationWalletId: row.destination_wallet_id,
  amount: toKobo(row.amount),
  currency: 'NGN',
  createdAt: row.created_at,
});

@Injectable()
export class TransfersService {
  private readonly logger = new Logger(TransfersService.name);

  constructor(private readonly db: DatabaseService) {}

  async create(dto: CreateTransferDto) {
    if (dto.sourceWalletId === dto.destinationWalletId) {
      throw new BadRequestException('Source and destination wallets must differ');
    }
    const { reference, sourceWalletId } = dto;
    try {
      const result = await this.db.transaction((tx) => this.execute(tx, dto));
      // Logged after commit, so the line never describes money that was rolled back.
      const outcome = result.created ? 'created' : 'replayed';
      this.logger.log({ event: 'transfer', outcome, reference, sourceWalletId, transactionId: result.transfer.id });
      return result;
    } catch (err) {
      if (err instanceof HttpException) {
        const rejection = { status: err.getStatus(), reason: err.message };
        this.logger.warn({ event: 'transfer_rejected', reference, sourceWalletId, ...rejection });
      }
      throw err;
    }
  }

  async findById(id: string) {
    const { rows } = await this.db.query<TransferRow>(
      `SELECT ${COLUMNS} FROM transactions WHERE id = $1 AND type = 'transfer'`,
      [id],
    );
    if (!rows[0]) throw new NotFoundException('Transfer not found');
    return toTransfer(rows[0]);
  }

  /** Runs inside one database transaction: any throw undoes every write. */
  private async execute(tx: PoolClient, dto: CreateTransferDto) {
    const { sourceWalletId, destinationWalletId, amount, reference } = dto;

    // Lock both wallets first, always in id order, so that opposite transfers cannot deadlock.
    const wallets = await tx.query<{ id: string; balance: string }>(
      'SELECT id, balance FROM wallets WHERE id = ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE',
      [[sourceWalletId, destinationWalletId]],
    );
    const source = wallets.rows.find((w) => w.id === sourceWalletId);
    const destination = wallets.rows.find((w) => w.id === destinationWalletId);
    if (!source) throw new NotFoundException('Source wallet not found');
    if (!destination) throw new NotFoundException('Destination wallet not found');

    // Look for a replay before checking funds: the original may have emptied the wallet.
    // The source lock means a concurrent twin has either committed or not started.
    const existing = await tx.query<TransferRow>(
      `SELECT ${COLUMNS} FROM transactions WHERE type = 'transfer' AND source_wallet_id = $1 AND reference = $2`,
      [sourceWalletId, reference],
    );
    if (existing.rows[0]) {
      const original = toTransfer(existing.rows[0]);
      if (original.destinationWalletId !== destinationWalletId || original.amount !== amount) {
        throw new ConflictException('Reference already used for a different transfer');
      }
      return { transfer: original, created: false };
    }

    if (toKobo(source.balance) < amount) throw new UnprocessableEntityException('Insufficient funds');
    if (!Number.isSafeInteger(toKobo(destination.balance) + amount)) {
      throw new UnprocessableEntityException('Destination wallet balance limit exceeded');
    }

    const inserted = await tx.query<TransferRow>(
      `INSERT INTO transactions (type, reference, source_wallet_id, destination_wallet_id, amount)
       VALUES ('transfer', $1, $2, $3, $4) RETURNING ${COLUMNS}`,
      [reference, sourceWalletId, destinationWalletId, amount],
    );
    const transactionId = inserted.rows[0].id;

    await this.post(tx, transactionId, sourceWalletId, 'debit', amount);
    await this.post(tx, transactionId, destinationWalletId, 'credit', amount);
    await enqueueNotifications(tx, transactionId);

    return { transfer: toTransfer(inserted.rows[0]), created: true };
  }

  /** Moves one wallet's balance and records the matching ledger entry. */
  private async post(
    tx: PoolClient,
    transactionId: string,
    walletId: string,
    direction: 'debit' | 'credit',
    amount: number,
  ) {
    // Relative update: the CHECK (balance >= 0) constraint still protects us if the funds check is wrong.
    const { rows } = await tx.query<{ balance: string }>(
      'UPDATE wallets SET balance = balance + $2, updated_at = now() WHERE id = $1 RETURNING balance',
      [walletId, direction === 'debit' ? -amount : amount],
    );
    await tx.query(
      `INSERT INTO ledger_entries (transaction_id, wallet_id, direction, amount, balance_after)
       VALUES ($1, $2, $3, $4, $5)`,
      [transactionId, walletId, direction, amount, rows[0].balance],
    );
  }
}
