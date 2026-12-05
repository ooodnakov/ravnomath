import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export function sha256Hex(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

export function randomToken(bytes = 32) {
  return randomBytes(bytes).toString('base64url');
}

export function safeEqual(given, secret, { minLength = 1 } = {}) {
  if (typeof given !== 'string' || typeof secret !== 'string') return false;
  if (secret.length < minLength || given.length === 0) return false;
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(secret).digest();
  return timingSafeEqual(a, b);
}

export function safeEqualSecret(given, secret) {
  return safeEqual(given, secret, { minLength: 32 });
}
