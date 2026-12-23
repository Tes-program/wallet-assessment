import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { DatabaseService } from '../src/database/database.service';
import { migrate } from '../src/database/migrator';

describe('customers and wallets', () => {
  let app: INestApplication;
  let db: DatabaseService;
  const http = () => request(app.getHttpServer());

  const createCustomer = async () => {
    const res = await http()
      .post('/customers')
      .send({ name: 'Ada', email: `${randomUUID()}@example.com` })
      .expect(201);
    return res.body.id as string;
  };

  beforeAll(async () => {
    await migrate(process.env.DATABASE_URL!);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    db = app.get(DatabaseService);
  });

  afterAll(async () => app?.close());

  it('creates a wallet with a zero NGN balance', async () => {
    const customerId = await createCustomer();
    const { body } = await http().post('/wallets').send({ customerId }).expect(201);
    expect(body).toMatchObject({ customerId, currency: 'NGN', balance: 0 });
    await http().get(`/wallets/${body.id}`).expect(200);
    await http()
      .get(`/wallets/${body.id}/balance`)
      .expect(200, { walletId: body.id, currency: 'NGN', balance: 0 });
  });

  it('lets one customer own several wallets', async () => {
    const customerId = await createCustomer();
    const first = await http().post('/wallets').send({ customerId }).expect(201);
    const second = await http().post('/wallets').send({ customerId }).expect(201);
    expect(first.body.id).not.toBe(second.body.id);
  });

  it('rejects a client-supplied balance', async () => {
    const customerId = await createCustomer();
    await http().post('/wallets').send({ customerId, balance: 1000 }).expect(400);
  });

  it('returns 404 for unknown customers and wallets, 400 for malformed ids', async () => {
    await http().post('/wallets').send({ customerId: randomUUID() }).expect(404);
    await http().get(`/wallets/${randomUUID()}`).expect(404);
    await http().get('/wallets/not-a-uuid').expect(400);
  });

  it('treats email as unique regardless of case', async () => {
    const email = `${randomUUID()}@example.com`;
    await http().post('/customers').send({ name: 'Ada', email }).expect(201);
    await http().post('/customers').send({ name: 'Ada', email: email.toUpperCase() }).expect(409);
  });

  it('enforces non-negative balances and no deletes in the database itself', async () => {
    const customerId = await createCustomer();
    const { body } = await http().post('/wallets').send({ customerId }).expect(201);
    await expect(db.query('UPDATE wallets SET balance = -1 WHERE id = $1', [body.id])).rejects.toMatchObject({
      code: '23514',
    });
    await expect(db.query('DELETE FROM wallets WHERE id = $1', [body.id])).rejects.toThrow('cannot be deleted');
  });

  it('reports health', async () => {
    await http().get('/health').expect(200, { status: 'ok', database: 'up' });
  });
});
