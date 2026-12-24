import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHmac, randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { DatabaseService } from '../src/database/database.service';
import { migrate } from '../src/database/migrator';

/**
 * The five financial invariants of Task 9, checked after one busy mixed workload:
 * concurrent transfers (some unaffordable), repeated deposits and injected failures.
 */
describe('financial invariants', () => {
  let app: INestApplication;
  let db: DatabaseService;
  let wallets: string[];
  const http = () => request(app.getHttpServer());

  /** A transfer or deposit of this many kobo between our wallets fails while the credit is written. */
  const POISON = 777;

  const wallet = async () => {
    const customer = await http()
      .post('/customers')
      .send({ name: 'Ada', email: `${randomUUID()}@example.com` })
      .expect(201);
    const { body } = await http().post('/wallets').send({ customerId: customer.body.id }).expect(201);
    return body.id as string;
  };

  const deposit = (walletId: string, amount: number, reference: string, eventId: string = randomUUID()) => {
    const body = JSON.stringify({
      eventId,
      eventType: 'deposit.success',
      data: { reference, walletId, amount, currency: 'NGN', status: 'successful' },
    });
    const signature = createHmac('sha256', process.env.PAYMENTX_WEBHOOK_SECRET!).update(body).digest('hex');
    return http().post('/webhooks/paymentx').set('content-type', 'application/json').set('x-paymentx-signature', signature).send(body);
  };

  const transfer = (sourceWalletId: string, destinationWalletId: string, amount: number, reference: string) =>
    http().post('/transfers').send({ sourceWalletId, destinationWalletId, amount, reference });

  const one = async (sql: string, params: unknown[] = [wallets]) => (await db.query(sql, params)).rows[0];
  const total = async () => Number((await one('SELECT sum(balance) AS n FROM wallets WHERE id = ANY($1)')).n);

  const succeeded: string[] = [];
  const failed: string[] = [];
  const statuses: number[] = [];
  const deposited = 4 * 10_000;

  beforeAll(async () => {
    await migrate(process.env.DATABASE_URL!);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.listen(0);
    db = app.get(DatabaseService);
    wallets = [await wallet(), await wallet(), await wallet(), await wallet()];

    // Each deposit is delivered three times at once.
    for (const id of wallets) {
      const reference = `INV-DEP-${randomUUID()}`;
      await Promise.all([1, 2, 3].map(() => deposit(id, 10_000, reference).expect(200)));
    }

    await db.query(`
      CREATE OR REPLACE FUNCTION test_poison() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.amount = ${POISON} AND NEW.wallet_id = ANY('{${wallets.join(',')}}'::uuid[]) THEN
          RAISE EXCEPTION 'injected failure';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER test_poison BEFORE INSERT ON ledger_entries
        FOR EACH ROW WHEN (NEW.direction = 'credit') EXECUTE FUNCTION test_poison();`);
    try {
      const sends = Array.from({ length: 40 }, (_, i) => {
        const reference = `INV-${i}-${randomUUID()}`;
        const amount = i % 10 === 9 ? POISON : [2_500, 9_000, 4_000, 15_000][i % 4];
        const source = wallets[i % 4];
        const destination = wallets[(i + 1 + (i % 3)) % 4];
        return transfer(source, destination, amount, reference).then((res) => {
          statuses.push(res.status);
          (res.status === 201 ? succeeded : failed).push(res.status === 201 ? res.body.id : reference);
        });
      });
      const failedDeposit = `INV-BAD-${randomUUID()}`;
      failed.push(failedDeposit);
      await Promise.all([...sends, deposit(wallets[0], POISON, failedDeposit).expect(500)]);
    } finally {
      await db.query('DROP TRIGGER test_poison ON ledger_entries; DROP FUNCTION test_poison()');
    }
  }, 30_000);

  afterAll(async () => app?.close());

  it('the workload exercised success, refusal and failure', () => {
    expect(new Set(statuses)).toEqual(new Set([201, 422, 500]));
  });

  it('1. wallet balances never become negative, at any point in their history', async () => {
    const row = await one(`SELECT (SELECT min(balance) FROM wallets WHERE id = ANY($1)) AS balance,
                                  (SELECT min(balance_after) FROM ledger_entries WHERE wallet_id = ANY($1)) AS history`);
    expect(Number(row.balance)).toBeGreaterThanOrEqual(0);
    expect(Number(row.history)).toBeGreaterThanOrEqual(0);
  });

  it('2. internal transfers neither create nor destroy funds', async () => {
    expect(await total()).toBe(deposited);
  });

  it('3. every successful transfer has one matching debit and one matching credit', async () => {
    expect(succeeded.length).toBeGreaterThan(0);
    const row = await one(
      `SELECT count(*)::int AS n FROM transactions t
       WHERE t.id = ANY($1)
         AND (SELECT count(*) FROM ledger_entries l WHERE l.transaction_id = t.id) = 2
         AND EXISTS (SELECT 1 FROM ledger_entries l WHERE l.transaction_id = t.id AND l.direction = 'debit'
                     AND l.wallet_id = t.source_wallet_id AND l.amount = t.amount)
         AND EXISTS (SELECT 1 FROM ledger_entries l WHERE l.transaction_id = t.id AND l.direction = 'credit'
                     AND l.wallet_id = t.destination_wallet_id AND l.amount = t.amount)`,
      [succeeded],
    );
    expect(row.n).toBe(succeeded.length);
  });

  it('4. an external deposit increases total customer balances exactly once', async () => {
    const before = await total();
    const reference = `INV-ONCE-${randomUUID()}`;
    const eventId = randomUUID();
    // The same event repeated, and new event ids for the same deposit, all at once; then once more.
    await Promise.all([eventId, eventId, randomUUID(), randomUUID()].map((id) => deposit(wallets[1], 3_000, reference, id).expect(200)));
    await deposit(wallets[1], 3_000, reference, eventId).expect(200);
    expect(await total()).toBe(before + 3_000);
  });

  it('5. failed financial transactions leave no partial records', async () => {
    const leftover = await one('SELECT count(*)::int AS n FROM transactions WHERE reference = ANY($1)', [failed]);
    expect(leftover.n).toBe(0);
    // Every record that exists for these wallets belongs to a complete transaction.
    const row = await one(`
      WITH ours AS (SELECT * FROM transactions WHERE destination_wallet_id = ANY($1))
      SELECT (SELECT count(*) FROM ours)::int AS transactions,
             (SELECT count(*) FROM ours WHERE type = 'deposit')::int AS deposits,
             (SELECT count(*) FROM ledger_entries WHERE transaction_id IN (SELECT id FROM ours))::int AS entries,
             (SELECT count(*) FROM ledger_entries WHERE wallet_id = ANY($1))::int AS wallet_entries,
             (SELECT count(*) FROM payment_events WHERE transaction_id IN (SELECT id FROM ours))::int AS events,
             (SELECT count(*) FROM notification_jobs WHERE wallet_id = ANY($1))::int AS jobs`);
    const transfers = row.transactions - row.deposits;
    expect(row.entries).toBe(2 * row.transactions);
    expect(row.wallet_entries).toBe(2 * transfers + row.deposits);
    expect(row.jobs).toBe(2 * transfers + row.deposits);
    expect(row.events).toBeGreaterThanOrEqual(row.deposits); // one deposit may have several event ids
  });
});
