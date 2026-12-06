import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export function sha256Hex(value: unknown): string {
  return createHash('sha256').update(String(value)).digest('hex');
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function safeEqual(
  given: unknown,
  secret: unknown,
  { minLength = 1 }: { minLength?: number } = {},
): boolean {
  if (typeof given !== 'string' || typeof secret !== 'string') return false;
  if (secret.length < minLength || given.length === 0) return false;
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(secret).digest();
  return timingSafeEqual(a, b);
}

export function safeEqualSecret(given: unknown, secret: unknown): boolean {
  return safeEqual(given, secret, { minLength: 32 });
}
