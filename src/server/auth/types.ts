import type { CredentialDeviceType } from '@simplewebauthn/server';

/**
 * Auth store data model. Persisted in DATA_DIR/auth.sqlite (node:sqlite, WAL mode).
 * All timestamps are epoch milliseconds (UTC). Secrets (session ids, pairing codes and
 * pending-request secrets) are stored only as SHA-256 hex digests; plaintext never touches disk.
 */

/** The single owner. Exactly one row, created lazily before the first registration. */
export interface OwnerRecord {
  /** WebAuthn user handle: 32 random bytes, base64url. Never changes, even after reset-passkeys. */
  userId: string;
  /** Display/user name shown by the authenticator ("Owner"). */
  userName: string;
  createdAt: number;
}

export interface PasskeyRecord {
  /** Credential ID, base64url (WebAuthn credential.id). Primary key. */
  id: string;
  /** COSE public key bytes. */
  publicKey: Uint8Array;
  /** Last seen signature counter. Many platform authenticators always report 0. */
  counter: number;
  transports: string[];
  deviceType: CredentialDeviceType;
  backedUp: boolean;
  /** Optional human label ("iPhone", "Mac"), from the User-Agent at registration. */
  label: string | null;
  createdAt: number;
  lastUsedAt: number | null;
}

export interface SetupRequestRecord {
  /** Opaque non-secret request id (16 hex chars). Only its prefix is displayed in CLI. */
  id: string;
  /** sha256(normalizedCode) hex. Unique while active. */
  codeHash: string;
  /** sha256(pendingSecret) hex. The raw 256-bit secret only lives in the HttpOnly cookie. */
  secretHash: string;
  /** sha256(clientIp) hex: grouping key for the per-IP cap. The raw IP is never stored. */
  ipHash: string;
  /** Sanitized, truncated User-Agent hint shown by `list-setup-requests` (like sessions.user_agent). */
  userAgent: string | null;
  createdAt: number;
  expiresAt: number;
  /** Set when approved via the server CLI; null while waiting for approval. */
  approvedAt: number | null;
}

/** Caps on active setup requests: per client IP (the real limit) and globally (backstop). */
export interface SetupRequestLimits {
  maxActive: number;
  maxPerIp: number;
}

export interface SessionRecord {
  /** sha256(session id) hex. Primary key. The raw 256-bit id only lives in the cookie. */
  idHash: string;
  /** Passkey used to log in (or register). Deleting the passkey kills its sessions. */
  credentialId: string;
  createdAt: number;
  /** Last time expiry was extended and the cookie re-issued (sliding renewal). */
  renewedAt: number;
  expiresAt: number;
  /** Truncated User-Agent, for a future "active sessions" list. */
  userAgent: string | null;
}

export type CreateSetupRequestResult = 'ok' | 'already_registered' | 'capacity_reached';

export type ApproveSetupRequestResult =
  | { status: 'ok'; id: string; expiresAt: number }
  | { status: 'already_registered' }
  | { status: 'not_found' };

export type RegisterFirstPasskeyResult = 'ok' | 'setup_not_approved' | 'already_registered';
