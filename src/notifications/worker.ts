import { Logger } from '@nestjs/common';
import { toKobo } from '../common/money';
import { DatabaseService } from '../database/database.service';
import { Notification, NotificationProvider } from './simulated-provider';

export interface WorkerOptions {
  maxAttempts: number;
  leaseMs: number;
  backoffMs: number;
}

export interface Job {
  id: string;
  transaction_id: string;
  wallet_id: string;
  attempts: number;
  lease_token: string;
}

const MAX_BACKOFF_MS = 60 * 60 * 1000;

export class NotificationWorker {
  private readonly logger = new Logger(NotificationWorker.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly provider: NotificationProvider,
    private readonly options: WorkerOptions,
  ) {}

  /** Handles at most one due job. Returns false when there was nothing to do. */
  async processOne(): Promise<boolean> {
    await this.buryExhausted();
    const job = await this.claim();
    if (!job) return false;
    try {
      // No database transaction or row lock is held while the provider is called.
      await this.send(await this.describe(job));
    } catch (err) {
      await this.fail(job, err instanceof Error ? err.message : String(err));
      return true;
    }
    // If this write fails, the lease expires and the job is sent again with the same id.
    await this.complete(job);
    return true;
  }

  /**
   * Takes one due job under a lease. SKIP LOCKED makes concurrent workers pick
   * different rows instead of queueing. The attempt is counted now, so that a
   * job which crashes its worker still runs out of attempts.
   */
  async claim(): Promise<Job | undefined> {
    const { rows } = await this.db.query<Job>(
      `UPDATE notification_jobs
       SET status = 'processing', attempts = attempts + 1, lease_token = gen_random_uuid(),
           available_at = now() + $1 * interval '1 millisecond'
       WHERE id = (
         SELECT id FROM notification_jobs
         WHERE status IN ('pending', 'processing') AND available_at <= now() AND attempts < $2
         ORDER BY available_at
         FOR UPDATE SKIP LOCKED
         LIMIT 1
       )
       RETURNING id, transaction_id, wallet_id, attempts, lease_token`,
      [this.options.leaseMs, this.options.maxAttempts],
    );
    return rows[0];
  }

  /** Records success only if no one else has taken the job since. */
  async complete(job: Job): Promise<boolean> {
    const { rowCount } = await this.db.query(
      `UPDATE notification_jobs
       SET status = 'delivered', delivered_at = now(), lease_token = NULL, last_error = NULL
       WHERE id = $1 AND lease_token = $2`,
      [job.id, job.lease_token],
    );
    if (!rowCount) this.logger.warn(`Job ${job.id}: lease lost, result not recorded`);
    return rowCount === 1;
  }

  private async fail(job: Job, error: string): Promise<void> {
    const delay = Math.min(this.options.backoffMs * 2 ** (job.attempts - 1), MAX_BACKOFF_MS);
    const dead = job.attempts >= this.options.maxAttempts;
    const { rowCount } = await this.db.query(
      `UPDATE notification_jobs
       SET status = $3, available_at = now() + $4 * interval '1 millisecond', lease_token = NULL, last_error = $5
       WHERE id = $1 AND lease_token = $2`,
      [job.id, job.lease_token, dead ? 'dead' : 'pending', delay, error.slice(0, 500)],
    );
    if (!rowCount) return;
    const message = `Job ${job.id} (transaction ${job.transaction_id}) attempt ${job.attempts} failed: ${error}`;
    if (dead) this.logger.error(`${message}. No attempts left, marked dead`);
    else this.logger.warn(`${message}. Retrying in ${delay} ms`);
  }

  /** Jobs whose last allowed attempt never reported back (the worker died). */
  private async buryExhausted(): Promise<void> {
    const { rows } = await this.db.query<{ id: string }>(
      `UPDATE notification_jobs
       SET status = 'dead', lease_token = NULL, last_error = coalesce(last_error, 'Lease expired on the last attempt')
       WHERE status IN ('pending', 'processing') AND available_at <= now() AND attempts >= $1
       RETURNING id`,
      [this.options.maxAttempts],
    );
    for (const { id } of rows) this.logger.error(`Job ${id}: no attempts left, marked dead`);
  }

  private async describe(job: Job): Promise<Notification> {
    const { rows } = await this.db.query<{ direction: 'debit' | 'credit'; amount: string }>(
      'SELECT direction, amount FROM ledger_entries WHERE transaction_id = $1 AND wallet_id = $2',
      [job.transaction_id, job.wallet_id],
    );
    return {
      notificationId: job.id,
      event: 'transaction.completed',
      transactionId: job.transaction_id,
      walletId: job.wallet_id,
      amount: toKobo(rows[0].amount),
      type: rows[0].direction,
    };
  }

  /** Gives up well before the lease ends, so a hung call does not overlap a retry. */
  private async send(notification: Notification): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Provider timed out')), this.options.leaseMs / 2);
    });
    try {
      await Promise.race([this.provider.send(notification), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}
