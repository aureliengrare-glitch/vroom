import {
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  startAuthentication,
  startRegistration,
} from '@simplewebauthn/browser';
import {
  AUTH_ROUTES,
  type AuthErrorCode,
  type AuthStatus,
  type SetupRequestResponse,
  type SetupStatusResponse,
} from '../shared/auth-api.ts';

const ERROR_MESSAGES: Record<AuthErrorCode, string> = {
  unauthenticated: 'Session expired. Please sign in again.',
  setup_not_approved: 'Code not approved or expired.',
  registration_closed: 'A passkey is already registered.',
  challenge_expired: 'This request expired. Please try again.',
  verification_failed: 'Passkey verification failed.',
  unknown_credential: 'This passkey is not recognized by this server.',
  bad_origin: 'Request rejected (invalid origin).',
  unsupported_media_type: 'Invalid request.',
  payload_too_large: 'Request too large.',
  rate_limited: 'Too many attempts. Please wait a few minutes.',
  capacity_reached: 'Too many pending requests. Try again in a few minutes.',
  bad_request: 'Invalid request.',
};

export class AuthClientError extends Error {
  override name = 'AuthClientError';
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export function formatAuthError(err: unknown): string {
  if (err instanceof AuthClientError) return err.message;
  if (err instanceof Error) {
    if (err.name === 'NotAllowedError') return 'Operation cancelled.';
    if (err.name === 'InvalidStateError') return 'This passkey is already registered on this device.';
    if (err.name === 'NotSupportedError') return 'Passkeys are not supported in this browser.';
    if (err.name === 'AbortError') return 'Operation cancelled.';
    if (err.message.toLowerCase().includes('fetch')) return 'Could not reach the server.';
  }
  return 'Something went wrong. Please try again.';
}

async function parseError(res: Response): Promise<AuthClientError> {
  try {
    const body = (await res.json()) as { error?: string };
    const code = body.error ?? 'bad_request';
    const msg = code in ERROR_MESSAGES ? ERROR_MESSAGES[code as AuthErrorCode] : `Server error (${res.status}).`;
    return new AuthClientError(code, msg);
  } catch {
    return new AuthClientError('bad_request', `Server error (${res.status}).`);
  }
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as T;
}

/**
 * Browser side of the passkey ceremonies (uses @simplewebauthn/browser startRegistration /
 * startAuthentication). All POSTs send Content-Type: application/json (required by the CSRF guard).
 */
export async function getAuthStatus(): Promise<AuthStatus> {
  const res = await fetch(AUTH_ROUTES.status, {
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as AuthStatus;
}

/** Starts (or replaces) a reverse-pairing request; sets the HttpOnly setup cookie. */
export async function requestSetupCode(): Promise<SetupRequestResponse> {
  return postJson<SetupRequestResponse>(AUTH_ROUTES.setupRequest, {});
}

/** Polls the state of the current browser's reverse-pairing request. */
export async function pollSetupStatus(): Promise<SetupStatusResponse> {
  return postJson<SetupStatusResponse>(AUTH_ROUTES.setupStatus, {});
}

/** First passkey (with approved reverse-pairing cookie) or backup passkey (logged in). */
export async function registerPasskey(): Promise<void> {
  const options = await postJson<PublicKeyCredentialCreationOptionsJSON>(AUTH_ROUTES.registerOptions, {});
  const response = await startRegistration({ optionsJSON: options });
  await postJson(AUTH_ROUTES.registerVerify, { response });
}

/** Usernameless login with a discoverable credential. */
export async function loginWithPasskey(): Promise<void> {
  const options = await postJson<PublicKeyCredentialRequestOptionsJSON>(AUTH_ROUTES.loginOptions, {});
  const response = await startAuthentication({ optionsJSON: options });
  await postJson(AUTH_ROUTES.loginVerify, { response });
}

export async function logout(): Promise<void> {
  await postJson(AUTH_ROUTES.logout, {});
}
