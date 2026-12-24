import 'dotenv/config';

const url = process.env.TEST_DATABASE_URL;
// Tests wipe data, so refuse to run against anything that is not a test database.
if (!url || !new URL(url).pathname.endsWith('_test')) {
  throw new Error('TEST_DATABASE_URL must point to a database whose name ends in _test');
}
process.env.DATABASE_URL = url;
process.env.PAYMENTX_WEBHOOK_SECRET = 'test-webhook-secret';
