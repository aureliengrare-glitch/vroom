/**
 * Zero-dependency Web Push sender implementing RFC 8292 (VAPID ES256 JWT) and RFC 8291 / RFC 8188
 * (aes128gcm content encryption) using Node 24's built-in node:crypto and global fetch.
 *
 * Compatible with Apple APNs (iOS 16.4+ Home Screen PWAs), FCM (Chrome/Android), and Mozilla
 * Autopush (Firefox), and uses the standard raw base64url P-256 key format (65-byte uncompressed
 * public key, 32-byte private scalar).
 */
import {
  createCipheriv,
  createDecipheriv,
  createECDH,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  hkdfSync,
  type KeyObject,
  randomBytes,
  sign,
} from 'node:crypto';
import type { PushPayload } from '../../shared/notifications.ts';
import { isPrivateIp } from '../http/client-ip.ts';

export interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

export interface StoredPushSubscription {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent: string | null;
  createdAt: number;
  lastUsedAt: number | null;
  /** Device or chosen locale (en, fr, …); null on subscriptions created before v0.6.0. */
  locale: string | null;
}

export type PushUrgency = 'very-low' | 'low' | 'normal' | 'high';

export interface PushSendOptions {
  ttlSeconds?: number;
  urgency?: PushUrgency;
  topic?: string;
  now?: () => number;
  fetchFn?: typeof fetch;
}

export interface PushSendResult {
  ok: boolean;
  status: number;
  /** True when the push service returned 404 or 410 (subscription expired/unsubscribed). */
  gone: boolean;
}

export interface WebPushSender {
  send(
    subscription: Pick<StoredPushSubscription, 'endpoint' | 'p256dh' | 'auth'>,
    payload: PushPayload,
    options?: PushSendOptions,
  ): Promise<PushSendResult>;
}

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const TOPIC_RE = /^[A-Za-z0-9_-]{1,32}$/;
const VAPID_JWT_TTL_SECONDS = 12 * 3600; // <= 24h required by Apple APNs
const AES128GCM_RECORD_SIZE = 4096;
const PUSH_TIMEOUT_MS = 10_000;
const LOCALHOST_NAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

export function base64urlEncode(buf: Uint8Array): string {
  return Buffer.from(buf).toString('base64url');
}

export function base64urlDecode(str: string): Buffer {
  if (!BASE64URL_RE.test(str)) {
    throw new Error('Invalid base64url string');
  }
  return Buffer.from(str, 'base64url');
}

/** Generate a fresh P-256 VAPID keypair in standard raw base64url format (65B pub, 32B priv). */
export function generateVapidKeyPair(): { publicKey: string; privateKey: string } {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = privateKey.export({ format: 'jwk' }) as { x?: string; y?: string; d?: string };
  if (!jwk.x || !jwk.y || !jwk.d) {
    throw new Error('Failed to export P-256 JWK');
  }
  const x = Buffer.from(jwk.x, 'base64url');
  const y = Buffer.from(jwk.y, 'base64url');
  const d = Buffer.from(jwk.d, 'base64url');
  const uncompressedPub = Buffer.concat([Buffer.from([0x04]), x, y]);
  return {
    publicKey: uncompressedPub.toString('base64url'),
    privateKey: d.toString('base64url'),
  };
}

/** Import raw base64url VAPID keys as a Node KeyObject (validates curve membership and pairing). */
export function vapidPrivateKeyObject(publicKeyB64: string, privateKeyB64: string): KeyObject {
  const pub = base64urlDecode(publicKeyB64);
  const priv = base64urlDecode(privateKeyB64);
  if (pub.length !== 65 || pub[0] !== 0x04) {
    throw new Error('VAPID_PUBLIC_KEY must be an uncompressed 65-byte P-256 public key (base64url)');
  }
  if (priv.length !== 32) {
    throw new Error('VAPID_PRIVATE_KEY must be a 32-byte P-256 private scalar (base64url)');
  }
  const x = pub.subarray(1, 33).toString('base64url');
  const y = pub.subarray(33, 65).toString('base64url');
  const d = priv.toString('base64url');
  const keyObj = createPrivateKey({
    key: { kty: 'EC', crv: 'P-256', x, y, d },
    format: 'jwk',
  });
  // Verify the provided public point actually matches the private scalar.
  const derivedJwk = createPublicKey(keyObj).export({ format: 'jwk' }) as { x?: string; y?: string };
  if (derivedJwk.x !== x || derivedJwk.y !== y) {
    throw new Error('VAPID_PUBLIC_KEY does not match VAPID_PRIVATE_KEY');
  }
  return keyObj;
}

export function validateVapidSubject(subject: string): boolean {
  if (subject.startsWith('mailto:')) {
    const addr = subject.slice('mailto:'.length);
    return addr.includes('@') && !/\s/.test(addr) && addr.length >= 3 && addr.length <= 254;
  }
  try {
    const u = new URL(subject);
    return u.protocol === 'https:' && Boolean(u.hostname);
  } catch {
    return false;
  }
}

/** Validate a browser push subscription endpoint (HTTPS only, never loopback/private to block SSRF). */
export function validatePushEndpoint(raw: string): { ok: true; url: URL } | { ok: false; reason: string } {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) {
    return { ok: false, reason: 'endpoint must be a non-empty URL' };
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: 'endpoint must be a valid URL' };
  }
  if (url.protocol !== 'https:') {
    return { ok: false, reason: 'endpoint must use https://' };
  }
  const bareHost = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!bareHost || LOCALHOST_NAMES.has(bareHost) || isPrivateIp(bareHost)) {
    return { ok: false, reason: 'endpoint must be a public push service host' };
  }
  return { ok: true, url };
}

/** Validate browser subscription encryption keys (65-byte uncompressed P-256 p256dh + 16-byte auth). */
export function validateSubscriptionKeys(
  p256dh: unknown,
  auth: unknown,
): { ok: true; p256dh: string; auth: string } | { ok: false; reason: string } {
  if (typeof p256dh !== 'string' || typeof auth !== 'string') {
    return { ok: false, reason: 'keys.p256dh and keys.auth must be base64url strings' };
  }
  try {
    const pub = base64urlDecode(p256dh);
    if (pub.length !== 65 || pub[0] !== 0x04) {
      return { ok: false, reason: 'keys.p256dh must be a 65-byte uncompressed P-256 public key' };
    }
    const authBuf = base64urlDecode(auth);
    if (authBuf.length !== 16) {
      return { ok: false, reason: 'keys.auth must be a 16-byte secret' };
    }
    // Verify the point is on the P-256 curve by importing it.
    createPublicKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: pub.subarray(1, 33).toString('base64url'),
        y: pub.subarray(33, 65).toString('base64url'),
      },
      format: 'jwk',
    });
    return { ok: true, p256dh, auth };
  } catch {
    return { ok: false, reason: 'invalid push subscription keys' };
  }
}

/** Build an RFC 8292 Authorization header (`vapid t=<jwt>, k=<publicKey>`). */
export function buildVapidAuthHeader(
  audienceOrigin: string,
  vapid: VapidConfig,
  nowSec = Math.floor(Date.now() / 1000),
): string {
  const keyObj = vapidPrivateKeyObject(vapid.publicKey, vapid.privateKey);
  const header = Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      aud: audienceOrigin,
      exp: nowSec + VAPID_JWT_TTL_SECONDS,
      sub: vapid.subject,
    }),
  ).toString('base64url');
  const signingInput = `${header}.${payload}`;
  const sig = sign('sha256', Buffer.from(signingInput, 'ascii'), {
    key: keyObj,
    dsaEncoding: 'ieee-p1363',
  });
  const jwt = `${signingInput}.${sig.toString('base64url')}`;
  return `vapid t=${jwt}, k=${vapid.publicKey}`;
}

/**
 * Encrypt a Web Push payload according to RFC 8291 (aes128gcm) and RFC 8188.
 * Optional `overrides` let unit tests verify exact byte output against RFC 8291 Appendix A.
 */
export function encryptWebPushPayload(
  plaintext: Uint8Array,
  uaPublicKeyB64: string,
  authSecretB64: string,
  overrides?: { asPrivateKey?: Buffer; salt?: Buffer; recordSize?: number },
): Buffer {
  const uaPublic = base64urlDecode(uaPublicKeyB64);
  const authSecret = base64urlDecode(authSecretB64);
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) {
    throw new Error('Invalid UA public key');
  }
  if (authSecret.length !== 16) {
    throw new Error('Invalid UA auth secret');
  }

  const ecdh = createECDH('prime256v1');
  if (overrides?.asPrivateKey) {
    ecdh.setPrivateKey(overrides.asPrivateKey);
  } else {
    ecdh.generateKeys();
  }
  const asPublic = ecdh.getPublicKey(); // 65-byte uncompressed point
  const ecdhSecret = ecdh.computeSecret(uaPublic);
  const salt = overrides?.salt ?? randomBytes(16);
  const rs = overrides?.recordSize ?? AES128GCM_RECORD_SIZE;

  // RFC 8291 §3.3: IKM = HKDF(salt=auth_secret, ikm=ecdh_secret, info="WebPush: info\0" || ua_pub || as_pub, 32)
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'ascii'), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, 32));

  // RFC 8291 §3.4 / RFC 8188 §2.2-2.3: CEK (16B) and NONCE (12B)
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'ascii'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'ascii'), 12));

  // RFC 8188 §2: final record delimiter is 0x02 (no extra padding)
  const padded = Buffer.concat([Buffer.from(plaintext), Buffer.from([0x02])]);
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const ciphertext = Buffer.concat([cipher.update(padded), cipher.final()]);
  const authTag = cipher.getAuthTag();

  // RFC 8188 §2.1 header: salt (16) || rs (4 BE) || idlen (1 = 65) || keyid (as_public, 65)
  const header = Buffer.alloc(16 + 4 + 1 + asPublic.length);
  salt.copy(header, 0);
  header.writeUInt32BE(rs, 16);
  header.writeUInt8(asPublic.length, 20);
  asPublic.copy(header, 21);

  return Buffer.concat([header, ciphertext, authTag]);
}

/** Decrypt an RFC 8291 aes128gcm message (used in tests to verify round-trip encryption). */
export function decryptWebPushPayload(body: Uint8Array, uaPrivateKey: Buffer, authSecret: Buffer): Buffer {
  const buf = Buffer.from(body);
  if (buf.length < 21 + 65 + 17) throw new Error('Encrypted payload too short');
  const salt = buf.subarray(0, 16);
  const idlen = buf.readUInt8(20);
  const asPublic = buf.subarray(21, 21 + idlen);
  const encrypted = buf.subarray(21 + idlen);
  const ciphertext = encrypted.subarray(0, encrypted.length - 16);
  const authTag = encrypted.subarray(encrypted.length - 16);

  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(uaPrivateKey);
  const uaPublic = ecdh.getPublicKey();
  const ecdhSecret = ecdh.computeSecret(asPublic);

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'ascii'), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'ascii'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'ascii'), 12));

  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(authTag);
  const padded = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  // Strip trailing 0x00 padding bytes and final 0x02 delimiter
  let end = padded.length - 1;
  while (end >= 0 && padded[end] === 0x00) end -= 1;
  if (end < 0 || padded[end] !== 0x02) throw new Error('Invalid RFC 8188 record delimiter');
  return padded.subarray(0, end);
}

export class NativeWebPushSender implements WebPushSender {
  readonly #vapid: VapidConfig;
  readonly #fetchFn: typeof fetch;

  constructor(vapid: VapidConfig, fetchFn: typeof fetch = fetch) {
    this.#vapid = vapid;
    this.#fetchFn = fetchFn;
  }

  async send(
    subscription: Pick<StoredPushSubscription, 'endpoint' | 'p256dh' | 'auth'>,
    payload: PushPayload,
    options: PushSendOptions = {},
  ): Promise<PushSendResult> {
    const endpointCheck = validatePushEndpoint(subscription.endpoint);
    if (!endpointCheck.ok) {
      return { ok: false, status: 400, gone: false };
    }
    const nowSec = Math.floor((options.now ? options.now() : Date.now()) / 1000);
    const authHeader = buildVapidAuthHeader(endpointCheck.url.origin, this.#vapid, nowSec);
    const encoded = encryptWebPushPayload(
      Buffer.from(JSON.stringify(payload), 'utf8'),
      subscription.p256dh,
      subscription.auth,
    );

    const headers: Record<string, string> = {
      Authorization: authHeader,
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(encoded.byteLength),
      TTL: String(options.ttlSeconds ?? 3600),
      Urgency: options.urgency ?? 'normal',
    };
    if (options.topic && TOPIC_RE.test(options.topic)) {
      headers.Topic = options.topic;
    }

    const fetchFn = options.fetchFn ?? this.#fetchFn;
    const res = await fetchFn(subscription.endpoint, {
      method: 'POST',
      headers,
      body: new Uint8Array(encoded),
      redirect: 'manual',
      signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
    });
    const gone = res.status === 404 || res.status === 410;
    return {
      ok: res.status >= 200 && res.status < 300,
      status: res.status,
      gone,
    };
  }
}
