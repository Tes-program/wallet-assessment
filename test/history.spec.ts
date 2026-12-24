import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { DatabaseService } from '../src/database/database.service';
import { migrate } from '../src/database/migrator';
import { fund } from './helpers';

describe('transaction history', () => {
  let app: INestApplication;
  let db: DatabaseService;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    await migrate(process.env.DATABASE_URL!);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    db = app.get(DatabaseService);
  });

  afterAll(async () => app?.close());

  const wallet = async () => {
    const customer = await http()
      .post('/customers')
      .send({ name: 'Ada', email: `${randomUUID()}@example.com` })
      .expect(201);
    const { body } = await http().post('/wallets').send({ customerId: customer.body.id }).expect(201);
    return body.id as string;
  };

  const send = (sourceWalletId: string, destinationWalletId: string, amount: number) =>
    http().post('/transfers').send({ sourceWalletId, destinationWalletId, amount, reference: randomUUID() }).expect(201);

  const history = async (id: string, query = '') =>
    (await http().get(`/wallets/${id}/transactions?${query}`).expect(200)).body;

  const amounts = async (id: string, query = '') => (await history(id, query)).data.map((i: any) => i.amount);

  /** Follows cursors to the end and returns every item. */
  const walk = async (id: string, query: string) => {
    const items: any[] = [];
    let cursor = '';
    do {
      const page = await history(id, `${query}${cursor}`);
      items.push(...page.data);
      cursor = page.nextCursor ? `&cursor=${page.nextCursor}` : '';
    } while (cursor);
    return items;
  };

  /** Deposit 10,000, send 3,000 to another wallet, receive 500 back. */
  const scenario = async () => {
    const [a, b] = [await wallet(), await wallet()];
    await fund(db, a, 10_000);
    await send(a, b, 3_000);
    await send(b, a, 500);
    return { a, b };
  };

  it('lists newest first and tells incoming from outgoing', async () => {
    const { a, b } = await scenario();
    const { data, nextCursor } = await history(a);
    expect(nextCursor).toBeNull();
    expect(data.map((i: any) => [i.type, i.direction, i.transactionType, i.amount, i.balanceAfter, i.counterpartyWalletId])).toEqual([
      ['credit', 'incoming', 'transfer', 500, 7_500, b],
      ['debit', 'outgoing', 'transfer', 3_000, 7_000, b],
      ['credit', 'incoming', 'deposit', 10_000, 10_000, null],
    ]);
  });

  it('filters by type, transaction type and amount, alone and combined', async () => {
    const { a } = await scenario();
    expect(await amounts(a, 'type=debit')).toEqual([3_000]);
    expect(await amounts(a, 'type=credit')).toEqual([500, 10_000]);
    expect(await amounts(a, 'transactionType=deposit')).toEqual([10_000]);
    expect(await amounts(a, 'transactionType=transfer')).toEqual([500, 3_000]);
    expect(await amounts(a, 'minAmount=3000')).toEqual([3_000, 10_000]); // inclusive
    expect(await amounts(a, 'maxAmount=3000')).toEqual([500, 3_000]);
    expect(await amounts(a, 'minAmount=501&maxAmount=9999')).toEqual([3_000]);
    expect(await amounts(a, 'type=credit&transactionType=transfer&minAmount=1')).toEqual([500]);
    expect(await amounts(a, 'type=debit&minAmount=5000')).toEqual([]);
  });

  it('filters by date: from is inclusive, to is exclusive, offsets are honoured', async () => {
    const id = await wallet();
    await fund(db, id, 1, '2025-01-01T00:00:00Z');
    await fund(db, id, 2, '2025-02-01T00:00:00Z');
    await fund(db, id, 3, '2025-03-01T00:00:00Z');
    expect(await amounts(id, 'from=2025-02-01T00:00:00Z')).toEqual([3, 2]);
    expect(await amounts(id, 'to=2025-02-01T00:00:00Z')).toEqual([1]);
    expect(await amounts(id, 'from=2025-01-15T00:00:00Z&to=2025-02-15T00:00:00Z')).toEqual([2]);
    expect(await amounts(id, `from=${encodeURIComponent('2025-02-01T01:00:00+01:00')}`)).toEqual([3, 2]);
  });

  it('pages through ties and sub-millisecond differences without skipping or repeating', async () => {
    const id = await wallet();
    // Within one millisecond, and two pairs with identical timestamps.
    const times = ['000001', '000002', '000002', '000003', '000999', '000999', '001000'];
    for (const [i, micros] of times.entries()) await fund(db, id, i + 1, `2025-06-01T12:00:00.${micros}Z`);
    for (const limit of [1, 2, 3]) {
      const items = await walk(id, `limit=${limit}`);
      expect(items.map((i) => i.amount)).toEqual([7, 6, 5, 4, 3, 2, 1]);
    }
    expect((await history(id, 'limit=1')).data[0].createdAt).toBe('2025-06-01T12:00:00.001000Z');
  });

  it('keeps filters across pages and gives no cursor on an exactly full last page', async () => {
    const id = await wallet();
    for (let amount = 1; amount <= 6; amount++) await fund(db, id, amount);
    expect((await walk(id, 'limit=2&minAmount=3')).map((i) => i.amount)).toEqual([6, 5, 4, 3]);
    const first = await history(id, 'limit=3');
    const last = await history(id, `limit=3&cursor=${first.nextCursor}`);
    expect(last.nextCursor).toBeNull();
  });

  it('is not shifted by transactions that arrive between pages', async () => {
    const id = await wallet();
    for (const amount of [1, 2, 3, 4]) await fund(db, id, amount);
    const first = await history(id, 'limit=2');
    await fund(db, id, 99);
    const second = await history(id, `limit=2&cursor=${first.nextCursor}`);
    expect(second.data.map((i: any) => i.amount)).toEqual([2, 1]);
  });

  it('dates an entry when it is written, not when its database transaction began', async () => {
    const [a, b] = [await wallet(), await wallet()];
    await fund(db, a, 100);
    await db.transaction(async (tx) => {
      await tx.query('SELECT now()'); // this transaction is now the older one
      await send(a, b, 10); // commits first
      const { rows } = await tx.query(
        `INSERT INTO transactions (type, reference, destination_wallet_id, amount)
         VALUES ('deposit', $1, $2, 7) RETURNING id`,
        [randomUUID(), b],
      );
      await tx.query(
        `INSERT INTO ledger_entries (transaction_id, system_account, direction, amount) VALUES ($1, 'PAYMENTX_CLEARING', 'debit', 7)`,
        [rows[0].id],
      );
      await tx.query('UPDATE wallets SET balance = balance + 7 WHERE id = $1', [b]);
      await tx.query(
        `INSERT INTO ledger_entries (transaction_id, wallet_id, direction, amount, balance_after) VALUES ($1, $2, 'credit', 7, 17)`,
        [rows[0].id, b],
      );
    });
    expect(await amounts(b)).toEqual([7, 10]);
  });

  it('applies a default limit of 20 and allows at most 100', async () => {
    const id = await wallet();
    for (let i = 0; i < 21; i++) await fund(db, id, 1);
    expect((await history(id)).data).toHaveLength(20);
    expect((await history(id, 'limit=100')).data).toHaveLength(21);
  });

  const cursor = (text: string) => Buffer.from(text).toString('base64url');

  it.each([
    'limit=0', 'limit=101', 'limit=abc', 'limit=1.5', 'limit=', 'limit=1&limit=2',
    'type=outgoing', 'transactionType=fee', 'minAmount=-1', 'minAmount=1e3', 'maxAmount=9007199254740992',
    'minAmount=5&maxAmount=4', 'from=yesterday', 'from=2025-01-01', 'from=2025-02-30T00:00:00Z',
    'from=2025-02-01T00:00:00Z&to=2025-01-01T00:00:00Z', 'offset=10', 'cursor=', 'cursor=garbage',
    `cursor=${cursor('2025-02-30T00:00:00.000000Z|1')}`,
    `cursor=${cursor("2025-01-01T00:00:00.000000Z|1; DROP TABLE wallets")}`,
    'type=debit%27%20OR%201%3D1--',
  ])('rejects ?%s', async (query) => {
    await http().get(`/wallets/${await wallet()}/transactions?${query}`).expect(400);
  });

  it('returns 404 for an unknown wallet and an empty page for a new one', async () => {
    await http().get(`/wallets/${randomUUID()}/transactions`).expect(404);
    expect(await history(await wallet())).toEqual({ data: [], nextCursor: null });
  });
});
