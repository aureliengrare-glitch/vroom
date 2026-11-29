import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** 256-bit random secret, base64url (43 chars). Used for session ids and pending setup cookies. */
export function randomSecret(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/**
 * SHA-256 hex digest used as the storage key for secrets. A plain hash (no salt/KDF) is
 * enough because inputs are 256-bit random values, not user-chosen passwords.
 */
export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex');
}

/** Constant-time equality of two hex digests (as produced by hashSecret). False on length mismatch. */
export function hashesEqual(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, 'hex');
  const bBuf = Buffer.from(b, 'hex');
  if (aBuf.length === 0 || aBuf.length !== bBuf.length) return false;
  return timingSafeEqual(aBuf, bBuf);
}
