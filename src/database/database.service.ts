import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { Pool, QueryResult, QueryResultRow, PoolClient } from 'pg';
import { loadConfig } from '../config';
import { isRetryable } from './pg-errors';

@Injectable()
export class DatabaseService implements OnApplicationShutdown {
  private readonly logger = new Logger(DatabaseService.name);
  private readonly pool: Pool;

  constructor() {
    const config = loadConfig();
    this.pool = new Pool({
      connectionString: config.databaseUrl,
      max: config.dbPoolMax,
      // Fail fast instead of queueing forever when the pool is exhausted.
      connectionTimeoutMillis: 5000,
      statement_timeout: 10000,
    });
    // Without this, an error on an idle connection crashes the process.
    this.pool.on('error', (err) => this.logger.error(`Idle connection error: ${err.message}`));
  }

  query<T extends QueryResultRow>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
    return this.pool.query<T>(sql, params);
  }

  async transaction<T>(work: (tx: PoolClient) => Promise<T>, maxAttempts = 3): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      const client = await this.pool.connect();
      let broken = false;
      try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        // A connection that cannot roll back must not go back into the pool.
        await client.query('ROLLBACK').catch(() => (broken = true));
        if (attempt >= maxAttempts || !isRetryable(err)) throw err;
        this.logger.warn(`Retrying transaction after a conflict (attempt ${attempt})`);
      } finally {
        client.release(broken);
      }
    }
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}
