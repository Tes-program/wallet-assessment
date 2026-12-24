import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { DatabaseService } from '../src/database/database.service';
import { migrate } from '../src/database/migrator';
import { fund, raceWhileLocked } from './helpers';

describe('transfers', () => {
  let app: INestApplication;
  let db: DatabaseService;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    await migrate(process.env.DATABASE_URL!);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.listen(0);
    db = app.get(DatabaseService);
  });

  afterAll(async () => app?.close());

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

  const send = (sourceWalletId: string, destinationWalletId: string, amount: unknown, reference: unknown = randomUUID()) =>
    http().post('/transfers').send({ sourceWalletId, destinationWalletId, amount, reference });

  const transfersFrom = async (walletId: string) =>
    (await db.query(`SELECT id FROM transactions WHERE type = 'transfer' AND source_wallet_id = $1`, [walletId])).rows;

  /** Balance equals the ledger, and each transfer is one equal debit and credit. */
  const expectConsistent = async (...walletIds: string[]) => {
    for (const id of walletIds) {
      const { rows } = await db.query(
        `SELECT w.balance = coalesce(sum(CASE l.direction WHEN 'credit' THEN l.amount ELSE -l.amount END), 0) AS ok
         FROM wallets w LEFT JOIN ledger_entries l ON l.wallet_id = w.id
         WHERE w.id = $1 GROUP BY w.id`,
        [id],
      );
      expect(rows[0].ok).toBe(true);
    }
    const unbalanced = await db.query(
      `SELECT t.id FROM transactions t LEFT JOIN ledger_entries l ON l.transaction_id = t.id
       WHERE t.type = 'transfer' AND (t.source_wallet_id = ANY($1::uuid[]) OR t.destination_wallet_id = ANY($1::uuid[]))
       GROUP BY t.id
       HAVING count(*) FILTER (WHERE l.direction = 'debit' AND l.wallet_id = t.source_wallet_id AND l.amount = t.amount) <> 1
           OR count(*) FILTER (WHERE l.direction = 'credit' AND l.wallet_id = t.destination_wallet_id AND l.amount = t.amount) <> 1`,
      [walletIds],
    );
    expect(unbalanced.rows).toEqual([]);
  };

  it('moves funds and records a debit and a credit with running balances', async () => {
    const [a, b] = [await wallet(10_000), await wallet()];
    const { body } = await send(a, b, 4_000, 'TRF-1').expect(201);
    expect(body).toMatchObject({ sourceWalletId: a, destinationWalletId: b, amount: 4_000, reference: 'TRF-1', currency: 'NGN' });
    await http().get(`/transfers/${body.id}`).expect(200, body);
    expect(await balanceOf(a)).toBe(6_000);
    expect(await balanceOf(b)).toBe(4_000);
    const entries = await db.query(
      'SELECT wallet_id, direction, amount, balance_after FROM ledger_entries WHERE transaction_id = $1 ORDER BY id',
      [body.id],
    );
    expect(entries.rows).toEqual([
      { wallet_id: a, direction: 'debit', amount: '4000', balance_after: '6000' },
      { wallet_id: b, direction: 'credit', amount: '4000', balance_after: '4000' },
    ]);
    await expectConsistent(a, b);
  });

  it('returns the original on retry after a lost response, even once the wallet is empty', async () => {
    const [a, b] = [await wallet(5_000), await wallet()];
    const first = await send(a, b, 5_000, 'TRF-retry').expect(201); // pretend the client never saw this
    const retry = await send(a, b, 5_000, 'TRF-retry').expect(200);
    expect(retry.body).toEqual(first.body);
    expect(await balanceOf(a)).toBe(0);
    expect(await balanceOf(b)).toBe(5_000);
    expect(await transfersFrom(a)).toHaveLength(1);
  });

  it('rejects reuse of a reference with a different amount or destination', async () => {
    const [a, b, c] = [await wallet(10_000), await wallet(), await wallet()];
    await send(a, b, 1_000, 'TRF-dup').expect(201);
    await send(a, b, 2_000, 'TRF-dup').expect(409);
    await send(a, c, 1_000, 'TRF-dup').expect(409);
    expect(await balanceOf(a)).toBe(9_000);
    expect(await balanceOf(c)).toBe(0);
  });

  it('scopes references to the source wallet', async () => {
    const [a, b] = [await wallet(1_000), await wallet(1_000)];
    await send(a, b, 100, 'SHARED').expect(201);
    await send(b, a, 100, 'SHARED').expect(201);
  });

  it('allows only one of two simultaneous 7,000 transfers from 10,000', async () => {
    const [a, b, c] = [await wallet(10_000), await wallet(), await wallet()];
    const results = await raceWhileLocked([a], [() => send(a, b, 7_000), () => send(a, c, 7_000)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 422]);
    expect(await balanceOf(a)).toBe(3_000);
    expect((await balanceOf(b)) + (await balanceOf(c))).toBe(7_000);
    expect(await transfersFrom(a)).toHaveLength(1);
    await expectConsistent(a, b, c);
  });

  it('makes exactly one transfer from concurrent identical requests', async () => {
    const [a, b] = [await wallet(10_000), await wallet()];
    const results = await raceWhileLocked([a], Array.from({ length: 8 }, () => () => send(a, b, 1_000, 'TRF-same')));
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 200, 200, 200, 201]);
    expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
    expect(await balanceOf(a)).toBe(9_000);
    expect(await balanceOf(b)).toBe(1_000);
    await expectConsistent(a, b);
  });

  it('leaves nothing behind when the database fails after the debit but before the credit', async () => {
    const [a, b] = [await wallet(10_000), await wallet()];
    // Fires on the credit entry, and only if the debit has really been applied by then.
    await db.query(`
      CREATE OR REPLACE FUNCTION test_fail_credit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.wallet_id = '${b}' AND EXISTS (
          SELECT 1 FROM ledger_entries l JOIN wallets w ON w.id = l.wallet_id
          WHERE l.transaction_id = NEW.transaction_id AND l.direction = 'debit' AND w.balance = 6000
        ) THEN
          RAISE EXCEPTION 'injected failure between debit and credit';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER test_fail_credit BEFORE INSERT ON ledger_entries
        FOR EACH ROW EXECUTE FUNCTION test_fail_credit();`);
    try {
      const res = await send(a, b, 4_000, 'TRF-crash').expect(500);
      expect(res.body).toEqual({ statusCode: 500, message: 'Internal server error' });
    } finally {
      await db.query('DROP TRIGGER test_fail_credit ON ledger_entries; DROP FUNCTION test_fail_credit()');
    }
    expect(await balanceOf(a)).toBe(10_000);
    expect(await balanceOf(b)).toBe(0);
    expect(await transfersFrom(a)).toHaveLength(0);
    await expectConsistent(a, b);
    // The reference was not consumed, so the client can safely retry.
    await send(a, b, 4_000, 'TRF-crash').expect(201);
  });

  it('keeps balances consistent under simultaneous opposite transfers', async () => {
    const [a, b] = [await wallet(10_000), await wallet(10_000)];
    const results = await raceWhileLocked(
      [a, b],
      Array.from({ length: 8 }, (_, i) => () => (i % 2 ? send(a, b, 300) : send(b, a, 100))),
    );
    expect(results.map((r) => r.status)).toEqual(Array(8).fill(201));
    expect(await balanceOf(a)).toBe(10_000 - 4 * 300 + 4 * 100);
    expect(await balanceOf(b)).toBe(10_000 + 4 * 300 - 4 * 100);
    await expectConsistent(a, b);
  });

  it('retries a transaction that PostgreSQL aborts to break a deadlock', async () => {
    const [a, b] = [await wallet(), await wallet()];
    let attempts = 0;
    let holding = 0;
    let release: () => void;
    const bothHoldFirstLock = new Promise<void>((resolve) => (release = resolve));
    const lockInOrder = (first: string, second: string) =>
      db.transaction(async (tx) => {
        attempts++;
        await tx.query('SELECT 1 FROM wallets WHERE id = $1 FOR NO KEY UPDATE', [first]);
        if (++holding === 2) release();
        await bothHoldFirstLock;
        await tx.query('SELECT 1 FROM wallets WHERE id = $1 FOR NO KEY UPDATE', [second]);
        return 'done';
      });
    await expect(Promise.all([lockInOrder(a, b), lockInOrder(b, a)])).resolves.toEqual(['done', 'done']);
    expect(attempts).toBe(3); // two first tries, one retry for the victim
  });

  it('rejects insufficient funds with 422 and writes nothing', async () => {
    const [a, b] = [await wallet(100), await wallet()];
    await send(a, b, 101).expect(422);
    expect(await balanceOf(a)).toBe(100);
    expect(await transfersFrom(a)).toHaveLength(0);
  });

  it.each([0, -1, 1.5, '100', null, undefined, true, Number.MAX_SAFE_INTEGER + 1])(
    'rejects the amount %p',
    async (amount) => {
      const [a, b] = [await wallet(1_000), await wallet()];
      await send(a, b, amount).expect(400);
      expect(await balanceOf(a)).toBe(1_000);
    },
  );

  it.each(['', 'x'.repeat(101), 'nul\u0000byte', 42, undefined])('rejects the reference %p', async (reference) => {
    const [a, b] = [await wallet(1_000), await wallet()];
    await http().post('/transfers').send({ sourceWalletId: a, destinationWalletId: b, amount: 1, reference }).expect(400);
  });

  it('rejects self-transfers, including ids that differ only in case', async () => {
    const a = await wallet(1_000);
    await send(a, a, 1).expect(400);
    await send(a, a.toUpperCase(), 1).expect(400);
  });

  it('returns 404 for wallets that do not exist', async () => {
    const a = await wallet(1_000);
    await send(a, randomUUID(), 1).expect(404);
    await send(randomUUID(), a, 1).expect(404);
    expect(await balanceOf(a)).toBe(1_000);
  });

  it('returns 404 for unknown transfers and deposits, 400 for malformed ids', async () => {
    const a = await wallet(1_000);
    const deposit = await db.query('SELECT id FROM transactions WHERE destination_wallet_id = $1', [a]);
    await http().get(`/transfers/${deposit.rows[0].id}`).expect(404);
    await http().get(`/transfers/${randomUUID()}`).expect(404);
    await http().get('/transfers/nope').expect(400);
  });
});
