import {
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type { OwnerRecord, PasskeyRecord } from './types.ts';

/**
 * Thin wrapper over @simplewebauthn/server so routes stay testable with a fake.
 *
 * Policy (see ARCHITECTURE.md §Auth):
 * - Registration: residentKey "required" (discoverable, usernameless login),
 *   userVerification "required", attestation "none", algorithms ES256 + RS256,
 *   excludeCredentials = existing passkeys.
 * - Authentication: allowCredentials empty (discoverable), userVerification "required".
 * - expectedOrigin = ORIGIN, expectedRPID = RP_ID from config; never derived from request headers.
 */
export interface WebAuthnConfig {
  rpId: string;
  rpName: string;
  origin: string;
}

export interface VerifiedRegistration {
  passkey: Omit<PasskeyRecord, 'label' | 'createdAt' | 'lastUsedAt'>;
}

export interface VerifiedAuthentication {
  credentialId: string;
  newCounter: number;
}

export interface WebAuthnService {
  registrationOptions(
    owner: OwnerRecord,
    existing: readonly PasskeyRecord[],
  ): Promise<PublicKeyCredentialCreationOptionsJSON>;
  verifyRegistration(
    response: RegistrationResponseJSON,
    expectedChallenge: string,
  ): Promise<VerifiedRegistration | null>;
  authenticationOptions(): Promise<PublicKeyCredentialRequestOptionsJSON>;
  /** `passkey` is looked up by response.id by the caller; null result = reject. */
  verifyAuthentication(
    response: AuthenticationResponseJSON,
    expectedChallenge: string,
    passkey: PasskeyRecord,
  ): Promise<VerifiedAuthentication | null>;
}

const CHALLENGE_TIMEOUT_MS = 60_000;
const SUPPORTED_ALGORITHMS = [-7, -257]; // ES256, RS256

export class SimpleWebAuthnService implements WebAuthnService {
  readonly #config: WebAuthnConfig;

  constructor(config: WebAuthnConfig) {
    this.#config = config;
  }

  registrationOptions(
    owner: OwnerRecord,
    existing: readonly PasskeyRecord[],
  ): Promise<PublicKeyCredentialCreationOptionsJSON> {
    const userIdBytes = Uint8Array.from(Buffer.from(owner.userId, 'base64url'));
    return generateRegistrationOptions({
      rpName: this.#config.rpName,
      rpID: this.#config.rpId,
      userID: userIdBytes,
      userName: 'owner',
      userDisplayName: owner.userName || 'Owner',
      timeout: CHALLENGE_TIMEOUT_MS,
      attestationType: 'none',
      supportedAlgorithmIDs: SUPPORTED_ALGORITHMS,
      authenticatorSelection: {
        residentKey: 'required',
        userVerification: 'required',
      },
      excludeCredentials: existing.map((k) => ({
        id: k.id,
        transports: k.transports as AuthenticatorTransport[],
      })),
    });
  }

  async verifyRegistration(
    response: RegistrationResponseJSON,
    expectedChallenge: string,
  ): Promise<VerifiedRegistration | null> {
    try {
      const verification = await verifyRegistrationResponse({
        response,
        expectedChallenge,
        expectedOrigin: this.#config.origin,
        expectedRPID: this.#config.rpId,
        requireUserVerification: true,
      });
      if (!verification.verified || !verification.registrationInfo) return null;
      const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
      return {
        passkey: {
          id: credential.id,
          publicKey: Uint8Array.from(credential.publicKey),
          counter: credential.counter,
          transports: credential.transports ?? response.response.transports ?? [],
          deviceType: credentialDeviceType,
          backedUp: credentialBackedUp,
        },
      };
    } catch {
      return null;
    }
  }

  authenticationOptions(): Promise<PublicKeyCredentialRequestOptionsJSON> {
    return generateAuthenticationOptions({
      rpID: this.#config.rpId,
      timeout: CHALLENGE_TIMEOUT_MS,
      userVerification: 'required',
      allowCredentials: [],
    });
  }

  async verifyAuthentication(
    response: AuthenticationResponseJSON,
    expectedChallenge: string,
    passkey: PasskeyRecord,
  ): Promise<VerifiedAuthentication | null> {
    try {
      const verification = await verifyAuthenticationResponse({
        response,
        expectedChallenge,
        expectedOrigin: this.#config.origin,
        expectedRPID: this.#config.rpId,
        requireUserVerification: true,
        credential: {
          id: passkey.id,
          publicKey: Uint8Array.from(passkey.publicKey),
          counter: passkey.counter,
          transports: passkey.transports as AuthenticatorTransport[],
        },
      });
      if (!verification.verified) return null;
      return {
        credentialId: verification.authenticationInfo.credentialID,
        newCounter: verification.authenticationInfo.newCounter,
      };
    } catch {
      return null;
    }
  }
}
