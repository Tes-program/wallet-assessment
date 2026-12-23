import { Injectable, NotFoundException } from '@nestjs/common';
import { toKobo } from '../common/money';
import { DatabaseService } from '../database/database.service';
import { isPgError, PG_FOREIGN_KEY_VIOLATION } from '../database/pg-errors';

interface WalletRow {
  id: string;
  customer_id: string;
  currency: string;
  balance: string;
  created_at: Date;
}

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
}
