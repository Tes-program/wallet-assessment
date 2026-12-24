import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Client, ClientBase } from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { DatabaseService } from '../src/database/database.service';
import { migrate } from '../src/database/migrator';
import { reconcile } from '../src/reconciliation/reconcile';
import { fund } from './helpers';

describe('reconciliation', () => {
  let app: INestApplication;
  let db: DatabaseService;
  let client: Client;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    await migrate(process.env.DATABASE_URL!);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    db = app.get(DatabaseService);
    client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
  });

  afterAll(async () => {
    await client?.end();
    await app?.close();
  });

  const wallet = async (balance = 0) => {
    const customer = await http()
      .post('/customers')
      .send({ name: 'Ada', email: `${randomUUID()}@example.com` })
      .expect(201);
    const { body } = await http().post('/wallets').send({ customerId: customer.body.id }).expect(201);
    if (balance) await fund(db, body.id, balance);
    return body.id as string;
  };

  const send = (sourceWalletId: string, destinationWalletId: string, amount: number) =>
    http().post('/transfers').send({ sourceWalletId, destinationWalletId, amount, reference: randomUUID() }).expect(201);

  /** The test database is shared, so look only at what this test made. */
  const findings = async (ids: string[], source: ClientBase = client) => {
    const report = await reconcile(source);
    return {
      wallets: report.wallets.filter((w) => ids.includes(w.walletId)),
      transactions: report.transactions.filter((t) => ids.includes(t.transactionId)),
      runningBalances: report.runningBalances.filter((r) => ids.includes(r.walletId)),
    };
  };
  const clean = { wallets: [], transactions: [], runningBalances: [] };

  const insertTransfer = async (from: string, to: string, amount: number) =>
    (
      await db.query(
        `INSERT INTO transactions (type, reference, source_wallet_id, destination_wallet_id, amount)
         VALUES ('transfer', $1, $2, $3, $4) RETURNING id`,
        [randomUUID(), from, to, amount],
      )
    ).rows[0].id as string;

  const entry = (tx: string, walletId: string, direction: string, amount: number, after: number) =>
    db.query(
      `INSERT INTO ledger_entries (transaction_id, wallet_id, direction, amount, balance_after) VALUES ($1, $2, $3, $4, $5)`,
      [tx, walletId, direction, amount, after],
    );

  it('reports nothing for money moved through the application', async () => {
    const [a, b] = [await wallet(10_000), await wallet()];
    const { body } = await send(a, b, 4_000);
    expect(await findings([a, b, body.id])).toEqual(clean);
  });

  it('detects a balance changed without a ledger entry, and does not repair it', async () => {
    const id = await wallet(45_000);
    await db.query('UPDATE wallets SET balance = balance + 5000 WHERE id = $1', [id]);
    try {
      expect((await findings([id])).wallets).toEqual([
        {
          walletId: id,
          recordedBalance: 50_000,
          expectedBalance: 45_000,
          difference: 5_000,
          status: 'discrepancy',
          ledger: { openingBalance: 0, externalDeposits: 45_000, transfersIn: 0, transfersOut: 0 },
        },
      ]);
      const { rows } = await db.query('SELECT balance FROM wallets WHERE id = $1', [id]);
      expect(rows[0].balance).toBe('50000');
    } finally {
      await db.query('UPDATE wallets SET balance = balance - 5000 WHERE id = $1', [id]);
    }
  });

  it('detects transfers with a missing or mismatched entry', async () => {
    const [a, b] = [await wallet(), await wallet()];
    const noCredit = await insertTransfer(a, b, 100);
    await entry(noCredit, a, 'debit', 100, 0);
    const wrongAmount = await insertTransfer(a, b, 100);
    await entry(wrongAmount, a, 'debit', 100, 0);
    await entry(wrongAmount, b, 'credit', 90, 90);
    const empty = await insertTransfer(a, b, 100);

    const found = (await findings([noCredit, wrongAmount, empty])).transactions;
    const problems = Object.fromEntries(found.map((t) => [t.transactionId, t.problems]));
    expect(problems[noCredit]).toEqual(['missing or wrong credit entry', 'has 1 ledger entries instead of 2']);
    expect(problems[wrongAmount]).toEqual(['missing or wrong credit entry']);
    expect(problems[empty]).toHaveLength(3);
  });

  it('detects a deposit with no payment event', async () => {
    const id = await wallet();
    const { rows } = await db.query(
      `INSERT INTO transactions (type, reference, destination_wallet_id, amount) VALUES ('deposit', $1, $2, 5) RETURNING id`,
      [randomUUID(), id],
    );
    expect((await findings([rows[0].id])).transactions[0].problems).toContain('deposit has no payment event');
  });

  it('detects a wrong running balance even when the final balance is right', async () => {
    const [a, b] = [await wallet(1_000), await wallet()];
    const tx = await insertTransfer(a, b, 100);
    await entry(tx, a, 'debit', 100, 123);
    await entry(tx, b, 'credit', 100, 100);
    await db.query('UPDATE wallets SET balance = balance - 100 WHERE id = $1', [a]);
    await db.query('UPDATE wallets SET balance = balance + 100 WHERE id = $1', [b]);
    expect(await findings([a, b, tx])).toEqual({
      ...clean,
      runningBalances: [{ walletId: a, firstBadTransactionId: tx, recordedBalanceAfter: 123, expectedBalanceAfter: 900 }],
    });
  });

  /** Runs `interfere` on reconciliation's own connection or beside it, right after its first read. */
  const interrupted = (interfere: () => Promise<unknown>) => {
    let queries = 0;
    return {
      query: async (sql: string) => {
        const result = await client.query(sql);
        if (++queries === 2) await interfere(); // 1 = BEGIN, 2 = first SELECT
        return result;
      },
    } as unknown as ClientBase;
  };

  it('reads one snapshot: all its queries describe the moment of the first', async () => {
    const [a, b] = [await wallet(10_000), await wallet()];
    // After the first read, money moves and then a balance is corrupted. Neither belongs to the snapshot.
    const source = interrupted(async () => {
      await send(a, b, 4_000);
      await db.query('UPDATE wallets SET balance = balance + 1 WHERE id = $1', [b]);
    });
    try {
      expect(await findings([a, b], source)).toEqual(clean);
      expect((await findings([a, b])).wallets).toHaveLength(1); // the next run sees it
    } finally {
      await db.query('UPDATE wallets SET balance = balance - 1 WHERE id = $1', [b]);
    }
  });

  it('runs in a transaction that PostgreSQL will not let write', async () => {
    const source = interrupted(() => client.query('UPDATE wallets SET updated_at = now()'));
    await expect(reconcile(source)).rejects.toMatchObject({ code: '25006' });
  });

  it('exits with code 2 from the command line when it finds a discrepancy', async () => {
    const id = await wallet(100);
    await db.query('UPDATE wallets SET balance = balance + 1 WHERE id = $1', [id]);
    try {
      const run = spawnSync(process.execPath, [join(__dirname, '..', 'dist', 'reconcile.js')], {
        env: process.env,
        maxBuffer: 50 * 1024 * 1024,
      });
      expect(run.status).toBe(2);
      expect(JSON.parse(run.stdout.toString()).status).toBe('discrepancy');
    } finally {
      await db.query('UPDATE wallets SET balance = balance - 1 WHERE id = $1', [id]);
    }
  });
});
