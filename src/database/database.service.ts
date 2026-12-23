import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { Pool, QueryResult, QueryResultRow } from 'pg';
import { loadConfig } from '../config';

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

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}
