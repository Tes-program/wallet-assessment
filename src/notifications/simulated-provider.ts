import { DatabaseService } from '../database/database.service';

export interface Notification {
  notificationId: string;
  event: 'transaction.completed';
  transactionId: string;
  walletId: string;
  amount: number;
  type: 'debit' | 'credit';
}

export interface NotificationProvider {
  send(notification: Notification): Promise<void>;
}

/**
 * Local stand-in for a real provider. Take it down and bring it back with
 * UPDATE sim_provider_control SET available = false (or true).
 * SIM_PROVIDER_CRASH=before-accept|after-accept kills the calling process, for tests.
 */
export class SimulatedProvider implements NotificationProvider {
  constructor(
    private readonly db: DatabaseService,
    private readonly crash = process.env.SIM_PROVIDER_CRASH,
  ) {}

  async send(notification: Notification): Promise<void> {
    if (this.crash === 'before-accept') process.kill(process.pid, 'SIGKILL');
    const control = await this.db.query<{ available: boolean }>('SELECT available FROM sim_provider_control');
    if (!control.rows[0].available) throw new Error('Provider unavailable');
    // Duplicate protection: a repeated id is counted, not accepted a second time.
    await this.db.query(
      `INSERT INTO sim_provider_notifications (notification_id, payload) VALUES ($1, $2)
       ON CONFLICT (notification_id)
       DO UPDATE SET times_received = sim_provider_notifications.times_received + 1`,
      [notification.notificationId, JSON.stringify(notification)],
    );
    if (this.crash === 'after-accept') process.kill(process.pid, 'SIGKILL');
  }
}
