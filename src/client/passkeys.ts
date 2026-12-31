import type {
  PasskeyAssertionResponseJSON,
  PasskeyCreationOptions,
  PasskeyRegistrationResponseJSON,
  PasskeyRequestOptions,
  PasskeyTransport,
} from '../shared/passkeys.js';

/** Passkeys need a secure context (HTTPS or localhost) and the WebAuthn API. */
export function passkeysSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.isSecureContext === true &&
    typeof window.PublicKeyCredential === 'function' &&
    typeof navigator !== 'undefined' &&
    Boolean(navigator.credentials)
  );
}

/**
 * True when the browser supports passkey autofill (conditional mediation). The login
 * page uses this to arm a silent `navigator.credentials.get({ mediation: 'conditional' })`
 * before the username field is focused.
 */
export async function passkeyConditionalAvailable(): Promise<boolean> {
  if (!passkeysSupported()) return false;
  const ctor = window.PublicKeyCredential as typeof PublicKeyCredential & {
    isConditionalMediationAvailable?: () => Promise<boolean>;
  };
  if (typeof ctor.isConditionalMediationAvailable !== 'function') return false;
  try {
    return await ctor.isConditionalMediationAvailable();
  } catch {
    return false;
  }
}

function base64urlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function bytesToBase64url(value: ArrayBuffer | ArrayBufferView): string {
  const bytes =
    value instanceof ArrayBuffer
      ? new Uint8Array(value)
      : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  let binary = '';
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function isPasskeyTransport(value: string): value is PasskeyTransport {
  return (
    value === 'usb' ||
    value === 'nfc' ||
    value === 'ble' ||
    value === 'hybrid' ||
    value === 'internal'
  );
}

function toCreationOptions(options: PasskeyCreationOptions): PublicKeyCredentialCreationOptions {
  return {
    challenge: base64urlToBytes(options.challenge),
    rp: { id: options.rp.id, name: options.rp.name },
    user: {
      id: base64urlToBytes(options.user.id),
      name: options.user.name,
      displayName: options.user.displayName,
    },
    pubKeyCredParams: options.pubKeyCredParams.map((parameter) => ({
      type: 'public-key' as const,
      alg: parameter.alg,
    })),
    timeout: options.timeout,
    attestation: options.attestation,
    authenticatorSelection: {
      residentKey: options.authenticatorSelection.residentKey,
      userVerification: options.authenticatorSelection.userVerification,
    },
    excludeCredentials: options.excludeCredentials.map((credential) => ({
      id: base64urlToBytes(credential.id),
      type: 'public-key' as const,
      ...(credential.transports
        ? { transports: credential.transports as AuthenticatorTransport[] }
        : {}),
    })),
  };
}

function toRequestOptions(options: PasskeyRequestOptions): PublicKeyCredentialRequestOptions {
  return {
    challenge: base64urlToBytes(options.challenge),
    rpId: options.rpId,
    timeout: options.timeout,
    userVerification: options.userVerification,
    ...(options.allowCredentials
      ? {
          allowCredentials: options.allowCredentials.map((credential) => ({
            id: base64urlToBytes(credential.id),
            type: 'public-key' as const,
            ...(credential.transports
              ? { transports: credential.transports as AuthenticatorTransport[] }
              : {}),
          })),
        }
      : {}),
  };
}

export async function createPasskeyCredential(
  options: PasskeyCreationOptions,
): Promise<PasskeyRegistrationResponseJSON> {
  const credential = (await navigator.credentials.create({
    publicKey: toCreationOptions(options),
  })) as PublicKeyCredential | null;
  if (!credential || !credential.rawId || !credential.response) {
    throw new DOMException('Passkey creation was cancelled.', 'NotAllowedError');
  }
  const response = credential.response as Partial<AuthenticatorAttestationResponse>;
  if (!response.clientDataJSON || !response.attestationObject) {
    throw new DOMException('The authenticator returned no attestation.', 'NotSupportedError');
  }
  const transports =
    typeof response.getTransports === 'function'
      ? response.getTransports().filter(isPasskeyTransport)
      : [];
  return {
    id: credential.id,
    rawId: bytesToBase64url(credential.rawId),
    type: 'public-key',
    response: {
      clientDataJSON: bytesToBase64url(response.clientDataJSON),
      attestationObject: bytesToBase64url(response.attestationObject),
      ...(transports.length > 0 ? { transports } : {}),
    },
    ...(credential.authenticatorAttachment
      ? { authenticatorAttachment: credential.authenticatorAttachment }
      : {}),
    clientExtensionResults:
      typeof credential.getClientExtensionResults === 'function'
        ? (credential.getClientExtensionResults() as Record<string, unknown>)
        : {},
  };
}

export async function getPasskeyCredential(
  options: PasskeyRequestOptions,
  request: { mediation?: 'conditional'; signal?: AbortSignal } = {},
): Promise<PasskeyAssertionResponseJSON> {
  const credential = (await navigator.credentials.get({
    publicKey: toRequestOptions(options),
    ...(request.mediation ? { mediation: request.mediation } : {}),
    ...(request.signal ? { signal: request.signal } : {}),
  })) as PublicKeyCredential | null;
  if (!credential || !credential.rawId || !credential.response) {
    throw new DOMException('Passkey sign-in was cancelled.', 'NotAllowedError');
  }
  const response = credential.response as Partial<AuthenticatorAssertionResponse>;
  if (!response.clientDataJSON || !response.authenticatorData || !response.signature) {
    throw new DOMException('The authenticator returned no assertion.', 'NotSupportedError');
  }
  const userHandle = response.userHandle;
  return {
    id: credential.id,
    rawId: bytesToBase64url(credential.rawId),
    type: 'public-key',
    response: {
      clientDataJSON: bytesToBase64url(response.clientDataJSON),
      authenticatorData: bytesToBase64url(response.authenticatorData),
      signature: bytesToBase64url(response.signature),
      // Safari reports a missing user handle as a zero-length ArrayBuffer, not null.
      userHandle:
        userHandle && userHandle.byteLength > 0 ? bytesToBase64url(userHandle) : null,
    },
    ...(credential.authenticatorAttachment
      ? { authenticatorAttachment: credential.authenticatorAttachment }
      : {}),
    clientExtensionResults:
      typeof credential.getClientExtensionResults === 'function'
        ? (credential.getClientExtensionResults() as Record<string, unknown>)
        : {},
  };
}

export function passkeyErrorMessage(error: unknown, fallback: string): string {
  const name = error instanceof Error ? error.name : '';
  if (name === 'NotAllowedError' || name === 'AbortError') {
    return 'The passkey request was cancelled or timed out.';
  }
  if (name === 'SecurityError') {
    return 'Passkeys need an HTTPS domain name or localhost; browsers do not accept a raw IP address as the passkey domain.';
  }
  if (name === 'InvalidStateError') {
    return 'This passkey is already registered on this account.';
  }
  if (name === 'NotSupportedError') {
    return 'This browser or device cannot use that passkey.';
  }
  return fallback;
}
