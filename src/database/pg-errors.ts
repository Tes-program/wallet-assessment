export const PG_UNIQUE_VIOLATION = '23505';
export const PG_FOREIGN_KEY_VIOLATION = '23503';

export function isPgError(err: unknown, code: string): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === code;
}

/** 40P01 = deadlock detected, 40001 = serialization failure. Both are safe to retry. */
export function isRetryable(err: unknown): boolean {
  return isPgError(err, '40P01') || isPgError(err, '40001');
}
