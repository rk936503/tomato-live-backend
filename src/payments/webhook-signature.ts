import { createHmac, timingSafeEqual } from 'node:crypto';

/** How far the signed time may be from now, in either direction. */
export const TOLERANCE_SECONDS = 5 * 60;

export type SignatureResult = 'valid' | 'invalid' | 'expired';

/** HMAC-SHA256(secret, "<t>.<raw body>"). */
function sign(secret: string, timestamp: string, rawBody: Buffer): Buffer {
  return createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest();
}

/** Checks a header of the form "t=<unix seconds>,v1=<hex HMAC-SHA256>". */
export function verifySignature(
  header: string | undefined,
  rawBody: Buffer | undefined,
  secret: string,
  nowSeconds: number,
): SignatureResult {
  const match = /^t=(\d{1,12}),\s*v1=([0-9a-f]{64})$/i.exec(header ?? '');
  if (!match || !rawBody) return 'invalid';
  const [, timestamp, received] = match;

  // Constant-time, so response times do not reveal how many bytes were right.
  // Lengths always match: the pattern above requires exactly 32 bytes of hex.
  if (!timingSafeEqual(sign(secret, timestamp, rawBody), Buffer.from(received, 'hex'))) {
    return 'invalid';
  }
  // The time is part of the signed text, so it can be trusted from here on.
  return Math.abs(nowSeconds - Number(timestamp)) <= TOLERANCE_SECONDS ? 'valid' : 'expired';
}
