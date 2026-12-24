import { INestApplication, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { JsonLogger } from '../src/common/json-logger';
import { DatabaseService } from '../src/database/database.service';
import { migrate } from '../src/database/migrator';
import { fund } from './helpers';

describe('security and observability', () => {
  let app: INestApplication;
  let db: DatabaseService;
  let lines: any[] = [];
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    await migrate(process.env.DATABASE_URL!);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    db = app.get(DatabaseService);
    Logger.overrideLogger(new JsonLogger((line) => lines.push(JSON.parse(line))));
  });

  beforeEach(() => (lines = []));
  afterAll(async () => app?.close());

  const wallet = async (balance = 0, name = 'Ada', email = `${randomUUID()}@example.com`) => {
    const customer = await http().post('/customers').send({ name, email }).expect(201);
    const { body } = await http().post('/wallets').send({ customerId: customer.body.id }).expect(201);
    if (balance) await fund(db, body.id, balance);
    return body.id as string;
  };

  /** The access line is written when the response finishes, which may be just after the client has it. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

  it('keeps a sensible caller request id, replaces anything else, and always returns one', async () => {
    await http().get('/health').set('x-request-id', 'abc-123').expect('x-request-id', 'abc-123');
    for (const bad of ['a'.repeat(65), 'has spaces', '{"level":"info"}']) {
      const res = await http().get('/health').set('x-request-id', bad);
      expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    }
  });

  it('ties a transfer log line to the request id and reference, after the body was parsed', async () => {
    const [a, b] = [await wallet(1_000), await wallet()];
    lines = [];
    const body = { sourceWalletId: a, destinationWalletId: b, amount: 10, reference: `REF-${randomUUID()}` };
    const { body: created } = await http().post('/transfers').set('x-request-id', 'trace-1').send(body).expect(201);
    await http().post('/transfers').set('x-request-id', 'trace-2').send({ ...body, amount: 11 }).expect(409);
    await settle();
    const of = (requestId: string) => lines.filter((l) => l.requestId === requestId);
    expect(of('trace-1')).toEqual([
      expect.objectContaining({ event: 'transfer', outcome: 'created', reference: body.reference, transactionId: created.id }),
      expect.objectContaining({ event: 'request', method: 'POST', route: '/transfers', status: 201 }),
    ]);
    expect(of('trace-2')[0]).toMatchObject({ level: 'warn', event: 'transfer_rejected', status: 409 });
  });

  it('logs no names, emails, secrets, signatures, URLs or bodies', async () => {
    const [name, email] = [`Zed-${randomUUID()}`, `zed-${randomUUID()}@example.com`];
    const id = await wallet(0, name, email);
    await http().post('/customers').send({ name, email }).expect(409);
    await http().post('/webhooks/paymentx').set('x-paymentx-signature', 'f'.repeat(64)).send({ marker: 'BODY-MARKER' }).expect(401);
    await http().get(`/wallets/${id}/transactions?limit=1&minAmount=424242`).expect(200);
    await settle();
    const text = JSON.stringify(lines);
    expect(lines.length).toBeGreaterThan(3);
    for (const secret of [name, email, process.env.PAYMENTX_WEBHOOK_SECRET!, 'f'.repeat(64), 'BODY-MARKER', '424242', id]) {
      expect(text).not.toContain(secret);
    }
  });

  it('logs an unexpected failure with its stack and request id, and tells the client nothing', async () => {
    const failOnCustomer = async (errcode: string) =>
      db.query(`
        CREATE OR REPLACE FUNCTION test_fail_customer() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.name = 'fail-me' THEN RAISE EXCEPTION 'internal detail' USING ERRCODE = '${errcode}'; END IF;
          RETURN NEW;
        END $$;
        DROP TRIGGER IF EXISTS test_fail_customer ON customers;
        CREATE TRIGGER test_fail_customer BEFORE INSERT ON customers FOR EACH ROW EXECUTE FUNCTION test_fail_customer();`);
    const attempt = () =>
      http().post('/customers').set('x-request-id', 'boom').send({ name: 'fail-me', email: `${randomUUID()}@example.com` });
    try {
      await failOnCustomer('P0001');
      await attempt().expect(500, { statusCode: 500, message: 'Internal server error' });
      expect(lines.find((l) => l.event === 'unhandled_error')).toMatchObject({
        level: 'error', requestId: 'boom', code: 'P0001', stack: expect.stringContaining('internal detail'),
      });
      // 57014 is what a statement timeout raises: the client should try again.
      await failOnCustomer('57014');
      await attempt().expect(503, { statusCode: 503, message: 'Service temporarily unavailable' }).expect('retry-after', '1');
    } finally {
      await db.query('DROP TRIGGER IF EXISTS test_fail_customer ON customers; DROP FUNCTION IF EXISTS test_fail_customer()');
    }
  });

  it.each([
    ['name', { name: 'a\u0000b', email: 'x@example.com' }],
    ['name with a newline', { name: 'a\nb', email: 'x@example.com' }],
    ['email', { name: 'Ada', email: 'a\u0000b@example.com' }],
  ])('answers 400, not 500, to control characters in a %s', async (_field, body) => {
    await http().post('/customers').send(body).expect(400);
  });

  it('stores SQL-looking text as plain text', async () => {
    const name = `Robert'); DROP TABLE wallets;--`;
    const { body } = await http().post('/customers').send({ name, email: `${randomUUID()}@example.com` }).expect(201);
    expect(body.name).toBe(name);
  });

  it('limits request bodies and hides the server framework', async () => {
    await http().post('/customers').send({ name: 'x'.repeat(17_000), email: 'a@example.com' }).expect(413);
    await http().post('/customers').type('form').send(`name=${'x'.repeat(17_000)}`).expect(413);
    await http().post('/customers').set('content-type', 'application/json').send('{"name":').expect(400);
    const res = await http().get('/health');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});
