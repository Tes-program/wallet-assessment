/** pg returns BIGINT as a string. Convert, and refuse to lose precision. */
export function toKobo(value: string): number {
  const amount = Number(value);
  if (!Number.isSafeInteger(amount)) throw new Error('Amount exceeds the safe integer range');
  return amount;
}
