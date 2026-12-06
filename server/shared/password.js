import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';

const SCRYPT_N = 32768;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

function scryptAsync(password, salt, keylen, options) {
  return new Promise((resolve, reject) => {
    scryptCb(password, salt, keylen, options, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

export async function hashPasswordScrypt(plain) {
  if (typeof plain !== 'string' || plain.length === 0) {
    throw new Error('Password must be a non-empty string');
  }
  const salt = randomBytes(16).toString('hex');
  const key = await scryptAsync(plain, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt}$${key.toString('hex')}`;
}

export async function hashPassword(plain) {
  if (typeof plain !== 'string' || plain.length === 0) {
    throw new Error('Password must be a non-empty string');
  }
  if (globalThis.Bun?.password?.hash) {
    return globalThis.Bun.password.hash(plain, {
      algorithm: 'argon2id',
      memoryCost: 19456,
      timeCost: 2,
    });
  }
  return hashPasswordScrypt(plain);
}

export async function verifyPassword(plain, stored) {
  if (typeof plain !== 'string' || typeof stored !== 'string' || !plain || !stored) {
    return false;
  }

  if (stored.startsWith('$argon2')) {
    if (globalThis.Bun?.password?.verify) {
      try {
        return await globalThis.Bun.password.verify(plain, stored);
      } catch {
        return false;
      }
    }
    return false;
  }

  if (stored.startsWith('scrypt$')) {
    const parts = stored.split('$');
    if (parts.length !== 6) return false;
    const N = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    const salt = parts[4];
    const keyHex = parts[5];
    if (
      !Number.isSafeInteger(N) ||
      !Number.isSafeInteger(r) ||
      !Number.isSafeInteger(p) ||
      N < 1024 ||
      r < 1 ||
      p < 1 ||
      !salt ||
      !/^[0-9a-f]+$/i.test(keyHex) ||
      keyHex.length % 2 !== 0
    ) {
      return false;
    }
    try {
      const expected = Buffer.from(keyHex, 'hex');
      const derived = await scryptAsync(plain, salt, expected.length, {
        N,
        r,
        p,
        maxmem: Math.max(SCRYPT_MAXMEM, 128 * N * r * 2),
      });
      if (derived.length !== expected.length) return false;
      return timingSafeEqual(derived, expected);
    } catch {
      return false;
    }
  }

  return false;
}
