import { ConflictException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { isPgError, PG_UNIQUE_VIOLATION } from '../database/pg-errors';
import { CreateCustomerDto } from './create-customer.dto';

interface CustomerRow {
  id: string;
  name: string;
  email: string;
  created_at: Date;
}

@Injectable()
export class CustomersService {
  constructor(private readonly db: DatabaseService) {}

  async create({ name, email }: CreateCustomerDto) {
    try {
      const { rows } = await this.db.query<CustomerRow>(
        'INSERT INTO customers (name, email) VALUES ($1, $2) RETURNING id, name, email, created_at',
        [name, email],
      );
      const row = rows[0];
      return { id: row.id, name: row.name, email: row.email, createdAt: row.created_at };
    } catch (err) {
      if (isPgError(err, PG_UNIQUE_VIOLATION)) {
        throw new ConflictException('A customer with this email already exists');
      }
      throw err;
    }
  }
}
