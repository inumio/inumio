/**
 * Wire shapes for the optional passkey endpoints. The server sends the WebAuthn options
 * with binary fields encoded as base64url; the browser converts them to ArrayBuffers and
 * sends the credential back in the same JSON-friendly form.
 */

export type PasskeyTransport = 'usb' | 'nfc' | 'ble' | 'hybrid' | 'internal';

export interface PasskeyCredentialDescriptor {
  id: string;
  type: 'public-key';
  transports?: PasskeyTransport[];
}

export interface PasskeyCredentialParameters {
  type: 'public-key';
  alg: number;
}

export interface PasskeyCreationOptions {
  challenge: string;
  rp: {
    id: string;
    name: string;
  };
  user: {
    id: string;
    name: string;
    displayName: string;
  };
  pubKeyCredParams: PasskeyCredentialParameters[];
  timeout: number;
  attestation: 'none';
  authenticatorSelection: {
    residentKey: 'preferred';
    userVerification: 'required';
  };
  excludeCredentials: PasskeyCredentialDescriptor[];
}

export interface PasskeyRequestOptions {
  challenge: string;
  rpId: string;
  timeout: number;
  userVerification: 'required' | 'preferred';
  allowCredentials?: PasskeyCredentialDescriptor[];
}

export interface PasskeyRegistrationResponseJSON {
  id: string;
  rawId: string;
  type: 'public-key';
  response: {
    clientDataJSON: string;
    attestationObject: string;
    transports?: PasskeyTransport[];
  };
  authenticatorAttachment?: string;
  clientExtensionResults?: Record<string, unknown>;
}

export interface PasskeyAssertionResponseJSON {
  id: string;
  rawId: string;
  type: 'public-key';
  response: {
    clientDataJSON: string;
    authenticatorData: string;
    signature: string;
    userHandle?: string | null;
  };
  authenticatorAttachment?: string;
  clientExtensionResults?: Record<string, unknown>;
}

export interface PasskeyInfo {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  transports: PasskeyTransport[];
}
