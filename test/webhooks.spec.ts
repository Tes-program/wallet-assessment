import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { spawn } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Client } from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { DatabaseService } from '../src/database/database.service';
import { migrate } from '../src/database/migrator';
import { raceWhileLocked, waitFor } from './helpers';

describe('PaymentX webhook', () => {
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

  const wallet = async () => {
    const customer = await http()
      .post('/customers')
      .send({ name: 'Ada', email: `${randomUUID()}@example.com` })
      .expect(201);
    const { body } = await http().post('/wallets').send({ customerId: customer.body.id }).expect(201);
    return body.id as string;
  };

  const balanceOf = async (id: string) => (await http().get(`/wallets/${id}/balance`).expect(200)).body.balance;

  const event = (walletId: string, data: object = {}, top: object = {}) => ({
    eventId: `evt-${randomUUID()}`,
    eventType: 'deposit.success',
    data: { reference: `DEP-${randomUUID()}`, walletId, amount: 25_000, currency: 'NGN', status: 'successful', ...data },
    ...top,
  });

  const sign = (body: string, secret = process.env.PAYMENTX_WEBHOOK_SECRET!) =>
    createHmac('sha256', secret).update(body).digest('hex');

  const post = (body: string, signature?: string) => {
    const req = http().post('/webhooks/paymentx').set('content-type', 'application/json');
    if (signature !== undefined) req.set('x-paymentx-signature', signature);
    return req.send(body);
  };

  const deliver = (payload: object) => {
    const body = JSON.stringify(payload);
    return post(body, sign(body));
  };

  const depositsTo = async (walletId: string) =>
    (await db.query(`SELECT id FROM transactions WHERE type = 'deposit' AND destination_wallet_id = $1`, [walletId]))
      .rows;

  const deliveries = async (reference: string) =>
    (await db.query('SELECT outcome, transaction_id FROM webhook_deliveries WHERE reference = $1 ORDER BY id', [reference]))
      .rows;

  const deliveryFor = async (body: string) =>
    (await db.query('SELECT outcome FROM webhook_deliveries WHERE body = $1', [Buffer.from(body)])).rows;

  it('credits the wallet once, balanced against the clearing account', async () => {
    const id = await wallet();
    const payload = event(id);
    const { body } = await deliver(payload).expect(200);
    expect(body.outcome).toBe('credited');
    expect(await balanceOf(id)).toBe(25_000);
    const entries = await db.query(
      'SELECT wallet_id, system_account, direction, amount, balance_after FROM ledger_entries WHERE transaction_id = $1 ORDER BY id',
      [body.transactionId],
    );
    expect(entries.rows).toEqual([
      { wallet_id: null, system_account: 'PAYMENTX_CLEARING', direction: 'debit', amount: '25000', balance_after: null },
      { wallet_id: id, system_account: null, direction: 'credit', amount: '25000', balance_after: '25000' },
    ]);
    expect(await deliveries(payload.data.reference)).toEqual([{ outcome: 'credited', transaction_id: body.transactionId }]);
  });

  it('verifies the bytes as sent, not a re-serialised copy', async () => {
    const id = await wallet();
    const body = JSON.stringify(event(id), null, 4) + '\n';
    await post(body, sign(body).toUpperCase()).expect(200);
    expect(await balanceOf(id)).toBe(25_000);
  });

  it('rejects missing, malformed, wrong and tampered signatures without recording anything', async () => {
    const id = await wallet();
    const body = JSON.stringify(event(id));
    await post(body).expect(401);
    await post(body, 'abc').expect(401);
    await post(body, 'z'.repeat(64)).expect(401);
    await post(body, sign(body, 'another-secret')).expect(401);
    await post(body.replace('25000', '95000'), sign(body)).expect(401);
    await post('not json', 'a'.repeat(64)).expect(401); // not parsed before verification
    expect(await balanceOf(id)).toBe(0);
    expect(await deliveryFor(body)).toEqual([]);
  });

  it('refuses an oversized body', async () => {
    const body = JSON.stringify({ padding: 'x'.repeat(70_000) });
    await post(body, sign(body)).expect(413);
  });

  it('answers 200 to a repeat delivery and to a new event id for the same deposit', async () => {
    const id = await wallet();
    const payload = event(id);
    const first = await deliver(payload).expect(200);
    const repeat = await deliver(payload).expect(200);
    const renamed = await deliver({ ...payload, eventId: `evt-${randomUUID()}` }).expect(200);
    for (const res of [repeat, renamed]) {
      expect(res.body).toMatchObject({ outcome: 'duplicate', transactionId: first.body.transactionId });
    }
    expect(await balanceOf(id)).toBe(25_000);
    expect((await deliveries(payload.data.reference)).map((d) => d.outcome)).toEqual(['credited', 'duplicate', 'duplicate']);
  });

  it('answers 409 to conflicting details and does not credit again', async () => {
    const [id, other] = [await wallet(), await wallet()];
    const payload = event(id);
    const { reference } = payload.data;
    await deliver(payload).expect(200);
    await deliver(event(id, { reference, amount: 1 })).expect(409);
    await deliver(event(other, { reference })).expect(409);
    await deliver(event(randomUUID(), { reference })).expect(409);
    await deliver({ ...payload, data: { ...payload.data, reference: `DEP-${randomUUID()}` } }).expect(409);
    expect(await balanceOf(id)).toBe(25_000);
    expect(await balanceOf(other)).toBe(0);
    expect(await depositsTo(id)).toHaveLength(1);
  });

  it('keeps a second event id bound to its deposit', async () => {
    const id = await wallet();
    const payload = event(id);
    const second = `evt-${randomUUID()}`;
    await deliver(payload).expect(200);
    await deliver({ ...payload, eventId: second }).expect(200);
    await deliver(event(id, {}, { eventId: second })).expect(409);
    expect(await balanceOf(id)).toBe(25_000);
  });

  it.each([
    ['identical deliveries', false],
    ['different event ids for one reference', true],
  ])('credits once for concurrent %s', async (_name, newEventIds) => {
    const id = await wallet();
    const payload = event(id);
    // All of them pass the lookups, then queue on the wallet lock.
    const results = await raceWhileLocked(
      [id],
      Array.from({ length: 6 }, () => () => deliver(newEventIds ? { ...payload, eventId: `evt-${randomUUID()}` } : payload)),
    );
    expect(results.map((r) => r.status)).toEqual(Array(6).fill(200));
    expect(results.filter((r) => r.body.outcome === 'credited')).toHaveLength(1);
    expect(results.filter((r) => r.body.outcome === 'duplicate')).toHaveLength(5);
    expect(await balanceOf(id)).toBe(25_000);
    expect(await depositsTo(id)).toHaveLength(1);
  });

  it.each([
    ['one reference', (a: object, b: any) => ({ ...b, data: { ...b.data, reference: (a as any).data.reference } })],
    ['one event id', (a: object, b: any) => ({ ...b, eventId: (a as any).eventId })],
  ])('credits only one wallet when two race for %s', async (_name, clash) => {
    const [a, b] = [await wallet(), await wallet()];
    const first = event(a);
    const second = clash(first, event(b));
    const results = await raceWhileLocked([a, b], [() => deliver(first), () => deliver(second)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await balanceOf(a)) + (await balanceOf(b))).toBe(25_000);
  });

  it('records a nonexistent wallet as rejected', async () => {
    const payload = event(randomUUID());
    await deliver(payload).expect(404);
    expect(await deliveries(payload.data.reference)).toEqual([{ outcome: 'rejected', transaction_id: null }]);
  });

  it.each([
    ['event type', 422, {}, { eventType: 'deposit.failed' }],
    ['status', 422, { status: 'pending' }, {}],
    ['currency', 422, { currency: 'USD' }, {}],
    ['zero amount', 422, { amount: 0 }, {}],
    ['negative amount', 422, { amount: -5 }, {}],
    ['fractional amount', 422, { amount: 10.5 }, {}],
    ['string amount', 422, { amount: '25000' }, {}],
    ['wallet id', 400, { walletId: 'wallet-001' }, {}],
    ['reference', 400, { reference: 'nul\u0000' }, {}],
    ['event id', 400, {}, { eventId: undefined }],
  ])('rejects and records an unsupported %s', async (_name, status, data, top) => {
    const id = await wallet();
    const body = JSON.stringify(event(id, data, top));
    await post(body, sign(body)).expect(status);
    expect(await balanceOf(id)).toBe(0);
    expect(await deliveryFor(body)).toEqual([{ outcome: 'rejected' }]);
  });

  it('records signed bytes that are not JSON', async () => {
    const body = `not json ${randomUUID()}`;
    await post(body, sign(body)).expect(400);
    expect(await deliveryFor(body)).toEqual([{ outcome: 'rejected' }]);
  });

  /** A trigger that runs `statement` as the wallet's credit entry is written, i.e. with money half moved. */
  const onCredit = async (walletId: string, statement: string) => {
    await db.query(`
      CREATE OR REPLACE FUNCTION test_on_credit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.wallet_id = '${walletId}' THEN ${statement}; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER test_on_credit BEFORE INSERT ON ledger_entries
        FOR EACH ROW EXECUTE FUNCTION test_on_credit();`);
    return () => db.query('DROP TRIGGER test_on_credit ON ledger_entries; DROP FUNCTION test_on_credit()');
  };

  it('leaves no partial records after a database failure, and the retry succeeds', async () => {
    const id = await wallet();
    const payload = event(id);
    const remove = await onCredit(id, `RAISE EXCEPTION 'injected failure'`);
    try {
      await deliver(payload).expect(500);
    } finally {
      await remove();
    }
    expect(await balanceOf(id)).toBe(0);
    expect(await depositsTo(id)).toEqual([]);
    await deliver(payload).expect(200);
    expect(await balanceOf(id)).toBe(25_000);
  });

  it('credits once when the process is killed mid-transaction and PaymentX redelivers', async () => {
    const id = await wallet();
    const payload = event(id);
    const body = JSON.stringify(payload);
    const remove = await onCredit(id, 'PERFORM pg_sleep(1.5)');
    const observer = new Client({ connectionString: process.env.DATABASE_URL });
    await observer.connect();
    const port = 4100 + Math.floor(Math.random() * 500);
    const child = spawn(process.execPath, [join(__dirname, '..', 'dist', 'main.js')], {
      env: { ...process.env, PORT: String(port) },
      stdio: 'ignore',
    });
    const sleeping = async () =>
      (await observer.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event = 'PgSleep'`)).rows[0].n;
    try {
      const url = `http://127.0.0.1:${port}`;
      await waitFor(() => fetch(`${url}/health`).then((r) => r.ok, () => false));
      const inFlight = fetch(`${url}/webhooks/paymentx`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-paymentx-signature': sign(body) },
        body,
      }).then(() => 'answered', () => 'connection lost');
      await waitFor(async () => (await sleeping()) === 1);
      child.kill('SIGKILL');
      expect(await inFlight).toBe('connection lost');
      await waitFor(async () => (await sleeping()) === 0);
    } finally {
      child.kill('SIGKILL');
      await observer.end();
      await remove();
    }
    expect(await balanceOf(id)).toBe(0);
    expect(await depositsTo(id)).toEqual([]);
    expect(await deliveryFor(body)).toEqual([{ outcome: 'received' }]);
    await deliver(payload).expect(200);
    expect(await balanceOf(id)).toBe(25_000);
  }, 20_000);

  it('does not allow financial records to be truncated', async () => {
    for (const table of ['ledger_entries', 'payment_events', 'webhook_deliveries']) {
      await expect(db.query(`TRUNCATE ${table}`)).rejects.toThrow(/append-only|cannot be deleted/);
    }
  });
});
