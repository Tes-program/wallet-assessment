import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { spawn } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { join } from 'node:path';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { DatabaseService } from '../src/database/database.service';
import { migrate } from '../src/database/migrator';
import { NotificationProvider, SimulatedProvider } from '../src/notifications/simulated-provider';
import { NotificationWorker } from '../src/notifications/worker';
import { fund, waitFor } from './helpers';

describe('notifications', () => {
  let app: INestApplication;
  let db: DatabaseService;
  const http = () => request(app.getHttpServer());
  const options = { maxAttempts: 3, leaseMs: 2_000, backoffMs: 50 };
  const worker = (overrides = {}, provider: NotificationProvider = new SimulatedProvider(db)) =>
    new NotificationWorker(db, provider, { ...options, ...overrides });

  beforeAll(async () => {
    await migrate(process.env.DATABASE_URL!);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.listen(0);
    db = app.get(DatabaseService);
  });

  beforeEach(async () => {
    // Other test files leave jobs behind; retire them so each test sees only its own.
    await db.query(`UPDATE notification_jobs SET status = 'delivered', lease_token = NULL, delivered_at = now()
                    WHERE status IN ('pending', 'processing')`);
    await setProvider(true);
  });

  afterAll(async () => {
    await setProvider(true);
    await app?.close();
  });

  const setProvider = (available: boolean) => db.query('UPDATE sim_provider_control SET available = $1', [available]);

  const wallet = async (balance = 0) => {
    const customer = await http()
      .post('/customers')
      .send({ name: 'Ada', email: `${randomUUID()}@example.com` })
      .expect(201);
    const { body } = await http().post('/wallets').send({ customerId: customer.body.id }).expect(201);
    if (balance) await fund(db, body.id, balance);
    return body.id as string;
  };

  const balanceOf = async (id: string) => (await http().get(`/wallets/${id}/balance`).expect(200)).body.balance;

  const transfer = async () => {
    const [a, b] = [await wallet(10_000), await wallet()];
    const body = { sourceWalletId: a, destinationWalletId: b, amount: 5_000, reference: randomUUID() };
    const res = await http().post('/transfers').send(body).expect(201);
    return { a, b, body, id: res.body.id as string };
  };

  const jobs = async (transactionId: string) =>
    (
      await db.query(
        `SELECT j.id, j.wallet_id, j.status, j.attempts, j.last_error, p.times_received, p.payload
         FROM notification_jobs j
         LEFT JOIN sim_provider_notifications p ON p.notification_id = j.id
         JOIN ledger_entries l ON l.transaction_id = j.transaction_id AND l.wallet_id = j.wallet_id
         WHERE j.transaction_id = $1 ORDER BY l.id`,
        [transactionId],
      )
    ).rows;

  const drain = async (w = worker()) => {
    while (await w.processOne());
  };
  const makeDue = () => db.query(`UPDATE notification_jobs SET available_at = now() WHERE status IN ('pending', 'processing')`);

  it('creates one job per wallet and delivers the debit and the credit', async () => {
    const { a, b, id } = await transfer();
    expect((await jobs(id)).map((j) => j.status)).toEqual(['pending', 'pending']); // the request did not send anything
    await drain();
    const [debit, credit] = await jobs(id);
    expect([debit.status, credit.status]).toEqual(['delivered', 'delivered']);
    expect(debit.payload).toEqual({
      notificationId: debit.id, event: 'transaction.completed', transactionId: id, walletId: a, amount: 5_000, type: 'debit',
    });
    expect(credit.payload).toMatchObject({ walletId: b, type: 'credit' });
  });

  it('creates one job for a deposit and none for duplicate deliveries or transfer replays', async () => {
    const id = await wallet();
    const body = JSON.stringify({
      eventId: randomUUID(),
      eventType: 'deposit.success',
      data: { reference: randomUUID(), walletId: id, amount: 700, currency: 'NGN', status: 'successful' },
    });
    const signature = createHmac('sha256', process.env.PAYMENTX_WEBHOOK_SECRET!).update(body).digest('hex');
    const deliver = () =>
      http().post('/webhooks/paymentx').set('content-type', 'application/json').set('x-paymentx-signature', signature).send(body);
    const first = await deliver().expect(200);
    await deliver().expect(200);
    expect(await jobs(first.body.transactionId)).toHaveLength(1);

    const t = await transfer();
    await http().post('/transfers').send(t.body).expect(200);
    expect(await jobs(t.id)).toHaveLength(2);
  });

  it('cannot commit money without its job: a failed job insert rolls everything back', async () => {
    const [a, b] = [await wallet(10_000), await wallet()];
    const body = { sourceWalletId: a, destinationWalletId: b, amount: 5_000, reference: randomUUID() };
    await db.query(`
      CREATE OR REPLACE FUNCTION test_fail_job() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.wallet_id = '${b}' THEN RAISE EXCEPTION 'injected: cannot publish job'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER test_fail_job BEFORE INSERT ON notification_jobs
        FOR EACH ROW EXECUTE FUNCTION test_fail_job();`);
    try {
      await http().post('/transfers').send(body).expect(500);
    } finally {
      await db.query('DROP TRIGGER test_fail_job ON notification_jobs; DROP FUNCTION test_fail_job()');
    }
    expect(await balanceOf(a)).toBe(10_000);
    expect(await balanceOf(b)).toBe(0);
    const { body: created } = await http().post('/transfers').send(body).expect(201);
    expect(await jobs(created.id)).toHaveLength(2);
  });

  it('keeps transfers working during an outage, backs off, and delivers after recovery', async () => {
    await setProvider(false);
    const { id } = await transfer();
    const w = worker({ backoffMs: 60_000 });
    await drain(w);
    for (const job of await jobs(id)) {
      expect(job).toMatchObject({ status: 'pending', attempts: 1, last_error: 'Provider unavailable' });
    }
    expect(await w.processOne()).toBe(false); // backing off, not hammering the provider
    await setProvider(true);
    await makeDue();
    await drain(w);
    expect((await jobs(id)).map((j) => [j.status, j.attempts])).toEqual([['delivered', 2], ['delivered', 2]]);
  });

  it('marks a repeatedly failing job dead after the configured attempts, leaving money untouched', async () => {
    await setProvider(false);
    const { a, b, id } = await transfer();
    const w = worker({ maxAttempts: 3, backoffMs: 1 });
    await waitFor(async () => {
      await w.processOne();
      return (await jobs(id)).every((j) => j.status === 'dead');
    });
    expect((await jobs(id)).map((j) => j.attempts)).toEqual([3, 3]);
    await setProvider(true);
    await makeDue();
    expect(await w.processOne()).toBe(false);
    expect([await balanceOf(a), await balanceOf(b)]).toEqual([5_000, 5_000]);
  });

  it('gives one job to only one of many workers', async () => {
    const { id } = await transfer();
    await db.query(`UPDATE notification_jobs SET status = 'delivered' WHERE transaction_id = $1 AND wallet_id =
                    (SELECT destination_wallet_id FROM transactions WHERE id = $1)`, [id]);
    const claims = await Promise.all(Array.from({ length: 8 }, () => worker().claim()));
    expect(claims.filter(Boolean)).toHaveLength(1);
  });

  it('skips a job another worker has locked instead of waiting behind it', async () => {
    const { id } = await transfer();
    const [first, second] = await jobs(id);
    await db.query(`UPDATE notification_jobs SET available_at = now() - interval '1 second' WHERE id = $1`, [first.id]);
    await db.transaction(async (tx) => {
      await tx.query('SELECT 1 FROM notification_jobs WHERE id = $1 FOR UPDATE', [first.id]);
      // Without SKIP LOCKED this claim blocks on the held row until the statement times out.
      const claimed = await Promise.race([
        worker().claim(),
        new Promise((resolve) => setTimeout(() => resolve('blocked'), 1_000)),
      ]);
      expect(claimed).toMatchObject({ id: second.id });
    });
  });

  it('delivers each job once when several workers drain a backlog together', async () => {
    const ids = [];
    for (let i = 0; i < 5; i++) ids.push((await transfer()).id);
    await Promise.all(Array.from({ length: 4 }, () => drain()));
    const all = (await Promise.all(ids.map(jobs))).flat();
    expect(all.map((j) => [j.status, j.attempts, j.times_received])).toEqual(Array(10).fill(['delivered', 1, 1]));
  });

  it('does not let a worker with an expired lease overwrite the new owner', async () => {
    await transfer();
    const [slow, fast] = [worker({ leaseMs: 1 }), worker()];
    const stale = (await slow.claim())!;
    await db.query(`UPDATE notification_jobs SET status = 'delivered', lease_token = NULL WHERE id <> $1 AND status = 'pending'`, [stale.id]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const current = (await fast.claim())!;
    expect(current.id).toBe(stale.id);
    expect(await slow.complete(stale)).toBe(false);
    expect(await fast.complete(current)).toBe(true);
  });

  it('treats a hung provider call as a failed attempt', async () => {
    const { id } = await transfer();
    await worker({ leaseMs: 200 }, { send: () => new Promise(() => {}) }).processOne();
    expect((await jobs(id)).map((j) => j.last_error)).toContain('Provider timed out');
  });

  /** Runs the real worker process until the simulated provider kills it mid-job. */
  const crashWorker = async (point: 'before-accept' | 'after-accept', env: Record<string, string> = {}) => {
    const child = spawn(process.execPath, [join(__dirname, '..', 'dist', 'worker.js')], {
      env: { ...process.env, SIM_PROVIDER_CRASH: point, NOTIFICATION_LEASE_MS: '200', ...env },
      stdio: 'ignore',
    });
    const [, signal] = await once(child, 'exit');
    expect(signal).toBe('SIGKILL');
  };

  it.each([
    ['during processing', 'before-accept' as const, 1],
    ['after the provider accepted, before completion was saved', 'after-accept' as const, 2],
  ])('recovers from a worker crash %s', async (_name, point, timesReceived) => {
    const { a, b, id } = await transfer();
    await crashWorker(point);
    const stuck = (await jobs(id)).find((j) => j.status === 'processing')!;
    expect(stuck).toMatchObject({ attempts: 1 });
    await waitFor(async () => {
      await drain();
      return (await jobs(id)).every((j) => j.status === 'delivered');
    });
    const retried = (await jobs(id)).find((j) => j.id === stuck.id)!;
    expect(retried).toMatchObject({ attempts: 2, times_received: point === 'after-accept' ? timesReceived : 1 });
    const accepted = await db.query(`SELECT 1 FROM sim_provider_notifications WHERE payload->>'transactionId' = $1`, [id]);
    expect(accepted.rows).toHaveLength(2); // one per wallet: the repeat was not accepted again
    expect([await balanceOf(a), await balanceOf(b)]).toEqual([5_000, 5_000]);
  }, 20_000);

  it('marks a job dead when the worker dies on its last attempt', async () => {
    const { id } = await transfer();
    await crashWorker('before-accept', { NOTIFICATION_MAX_ATTEMPTS: '1' });
    await waitFor(async () => {
      await drain(worker({ maxAttempts: 1 }));
      return (await jobs(id)).some((j) => j.status === 'dead');
    });
    expect((await jobs(id)).map((j) => j.status).sort()).toEqual(['dead', 'delivered']);
  }, 20_000);
});
