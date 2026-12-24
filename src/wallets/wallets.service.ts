import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { toKobo } from '../common/money';
import { DatabaseService } from '../database/database.service';
import { isPgError, PG_FOREIGN_KEY_VIOLATION } from '../database/pg-errors';
import { HistoryQueryDto } from './history-query.dto';
import { buildHistoryQuery, decodeCursor, encodeCursor } from './history.query';

interface WalletRow {
  id: string;
  customer_id: string;
  currency: string;
  balance: string;
  created_at: Date;
}

interface HistoryRow {
  id: string;
  transaction_id: string;
  direction: 'debit' | 'credit';
  amount: string;
  balance_after: string;
  at: string;
  transaction_type: 'transfer' | 'deposit';
  reference: string;
  source_wallet_id: string | null;
  destination_wallet_id: string;
}

const toHistoryItem = (row: HistoryRow) => ({
  id: row.id,
  transactionId: row.transaction_id,
  transactionType: row.transaction_type,
  type: row.direction,
  direction: row.direction === 'debit' ? 'outgoing' : 'incoming',
  amount: toKobo(row.amount),
  balanceAfter: toKobo(row.balance_after),
  reference: row.reference,
  // A deposit comes from outside: there is no other wallet.
  counterpartyWalletId: row.direction === 'debit' ? row.destination_wallet_id : row.source_wallet_id,
  createdAt: row.at,
});

const COLUMNS = 'id, customer_id, currency, balance, created_at';

const toWallet = (row: WalletRow) => ({
  id: row.id,
  customerId: row.customer_id,
  currency: row.currency,
  balance: toKobo(row.balance),
  createdAt: row.created_at,
});

@Injectable()
export class WalletsService {
  constructor(private readonly db: DatabaseService) {}

  /** The balance is never taken from the client: the database default (0) applies. */
  async create(customerId: string) {
    try {
      const { rows } = await this.db.query<WalletRow>(
        `INSERT INTO wallets (customer_id) VALUES ($1) RETURNING ${COLUMNS}`,
        [customerId],
      );
      return toWallet(rows[0]);
    } catch (err) {
      if (isPgError(err, PG_FOREIGN_KEY_VIOLATION)) throw new NotFoundException('Customer not found');
      throw err;
    }
  }

  async findById(id: string) {
    const { rows } = await this.db.query<WalletRow>(`SELECT ${COLUMNS} FROM wallets WHERE id = $1`, [id]);
    if (!rows[0]) throw new NotFoundException('Wallet not found');
    return toWallet(rows[0]);
  }

  /** Newest first. */
  async history(walletId: string, query: HistoryQueryDto) {
    const { minAmount, maxAmount, from, to, cursor, limit } = query;
    if (minAmount && maxAmount && minAmount > maxAmount) {
      throw new BadRequestException('minAmount must not exceed maxAmount');
    }
    if (from && to && Date.parse(from) >= Date.parse(to)) throw new BadRequestException('from must be before to');
    const after = cursor === undefined ? null : decodeCursor(cursor);
    if (cursor !== undefined && !after) throw new BadRequestException('Invalid cursor');
    await this.findById(walletId); // 404 rather than an empty list for an unknown wallet

    const { sql, params } = buildHistoryQuery(walletId, query, after);
    const { rows } = await this.db.query<HistoryRow>(sql, params);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      data: page.map(toHistoryItem),
      nextCursor: rows.length > limit ? encodeCursor({ at: last.at, id: last.id }) : null,
    };
  }
}
