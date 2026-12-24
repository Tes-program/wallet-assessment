export interface Deposit {
  eventId: string;
  reference: string;
  walletId: string;
  amount: number;
}

export class Rejection {
  constructor(
    readonly status: 400 | 404 | 422,
    readonly reason: string,
  ) {}
}

const TEXT = /^[\x20-\x7E]{1,100}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isText = (value: unknown): value is string => typeof value === 'string' && TEXT.test(value);

/** Call only after the signature check. Unknown extra fields are ignored. */
export function parseDeposit(body: Buffer): Deposit | Rejection {
  let payload: any;
  try {
    payload = JSON.parse(body.toString('utf8'));
  } catch {
    return new Rejection(400, 'Body is not valid JSON');
  }
  const data = payload?.data;
  if (!isText(payload?.eventId) || !isText(data?.reference) || !isText(data?.walletId) || !UUID.test(data.walletId)) {
    return new Rejection(400, 'eventId, data.reference or data.walletId is missing or malformed');
  }
  if (payload.eventType !== 'deposit.success' || data.status !== 'successful') {
    return new Rejection(422, 'Only successful deposit.success events are supported');
  }
  if (data.currency !== 'NGN') return new Rejection(422, 'Only NGN is supported');
  if (!Number.isSafeInteger(data.amount) || data.amount <= 0) {
    return new Rejection(422, 'data.amount must be a positive integer in kobo');
  }
  return {
    eventId: payload.eventId,
    reference: data.reference,
    walletId: data.walletId.toLowerCase(),
    amount: data.amount,
  };
}
