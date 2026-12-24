import 'dotenv/config';

export function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
}

function positiveInt(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer`);
  return value;
}

export const loadConfig = () => ({
  databaseUrl: required('DATABASE_URL'),
  port: positiveInt('PORT', 3000),
  dbPoolMax: positiveInt('DB_POOL_MAX', 10),
});

export const loadWorkerConfig = () => ({
  maxAttempts: positiveInt('NOTIFICATION_MAX_ATTEMPTS', 8),
  leaseMs: positiveInt('NOTIFICATION_LEASE_MS', 30_000),
  backoffMs: positiveInt('NOTIFICATION_BACKOFF_MS', 5_000),
  pollMs: positiveInt('NOTIFICATION_POLL_MS', 500),
});
