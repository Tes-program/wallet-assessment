import { createHmac, timingSafeEqual } from 'node:crypto';

/** True only if `signature` is the hex HMAC-SHA256 of exactly these bytes. */
export function isValidSignature(body: Buffer, signature: string | undefined, secret: string): boolean {
  if (!signature || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  const expected = createHmac('sha256', secret).update(body).digest();
  // Constant-time: response timing must not reveal how much of a guess was right.
  return timingSafeEqual(Buffer.from(signature, 'hex'), expected);
}
