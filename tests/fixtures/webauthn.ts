// Autenticatore WebAuthn software per i test d'integrazione di ADM-T01 (07, nota (1) del piano: le cerimonie della
// passkey sull'host admin non si possono fare con Chromium in sviluppo, perché l'rpID è app.localhost). Fa quello che
// fa un autenticatore di piattaforma con la verifica dell'utente:
// - registrazione: una chiave P-256 nuova (node:crypto), l'id della credenziale casuale di 16 byte, attestazione `none`
//   (attStmt vuoto), authenticatorData con l'hash SHA-256 dell'rpID, i flag UP (0x01), UV (0x04) e AT (0x40), il
//   contatore 0 e la chiave pubblica COSE (EC2, ES256: kty 2, alg -7, crv 1, x, y);
// - accesso: authenticatorData con l'hash dell'rpID, i flag UP e UV e un contatore che cresce di 1 a ogni accesso, e la
//   firma ECDSA-SHA256 (DER, come la vuole SimpleWebAuthn) di authenticatorData || SHA-256(clientDataJSON).
// clientDataJSON porta il tipo della cerimonia, la sfida delle opzioni così com'è (base64url) e l'origine data dal test
// (`http://admin.localhost:3000`): SimpleWebAuthn controlla l'hash dell'rpID e l'origine separatamente, il legame fra
// origine e dominio lo impone solo il browser. La codifica CBOR minima (interi, stringhe di byte e di testo, mappe) è
// scritta qui, senza dipendenze nuove. Le risposte hanno la forma JSON di @simplewebauthn/browser, quella che il client
// di Better Auth manda a /passkey/verify-registration e /passkey/verify-authentication.
import { createHash, generateKeyPairSync, type KeyObject, randomBytes, sign } from 'node:crypto';

// --- CBOR minimo (RFC 8949) ---

type CborValue = number | string | Uint8Array | ReadonlyMap<CborValue, CborValue>;

function cborHead(major: number, length: number): Buffer {
  if (length < 24) return Buffer.from([(major << 5) | length]);
  if (length < 0x100) return Buffer.from([(major << 5) | 24, length]);
  if (length < 0x10000) {
    const head = Buffer.alloc(3);
    head[0] = (major << 5) | 25;
    head.writeUInt16BE(length, 1);
    return head;
  }
  const head = Buffer.alloc(5);
  head[0] = (major << 5) | 26;
  head.writeUInt32BE(length, 1);
  return head;
}

/** La codifica CBOR del valore: interi, stringhe di testo, stringhe di byte e mappe. */
export function cborEncode(value: CborValue): Buffer {
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) throw new Error('cborEncode: solo interi.');
    return value >= 0 ? cborHead(0, value) : cborHead(1, -1 - value);
  }
  if (typeof value === 'string') {
    const bytes = Buffer.from(value, 'utf8');
    return Buffer.concat([cborHead(3, bytes.length), bytes]);
  }
  if (value instanceof Uint8Array) return Buffer.concat([cborHead(2, value.length), Buffer.from(value)]);
  const parts: Buffer[] = [cborHead(5, value.size)];
  for (const [key, item] of value) parts.push(cborEncode(key), cborEncode(item));
  return Buffer.concat(parts);
}

// --- Autenticatore ---

const FLAG_UP = 0x01;
const FLAG_UV = 0x04;
const FLAG_AT = 0x40;

const sha256 = (data: Uint8Array | string) => createHash('sha256').update(data).digest();
const b64url = (data: Uint8Array) => Buffer.from(data).toString('base64url');

/** Le opzioni di registrazione come le restituisce /passkey/generate-register-options (le parti che servono). */
export interface RegistrationOptions {
  challenge: string;
  rp: { id?: string; name?: string };
  user?: { id?: string; name?: string };
}

/** Le opzioni di accesso come le restituisce /passkey/generate-authenticate-options (le parti che servono). */
export interface AuthenticationOptions {
  challenge: string;
  rpId?: string;
}

export interface RegistrationResponse {
  id: string;
  rawId: string;
  type: 'public-key';
  authenticatorAttachment: 'platform';
  clientExtensionResults: Record<string, never>;
  response: { clientDataJSON: string; attestationObject: string; transports: string[] };
}

export interface AuthenticationResponse {
  id: string;
  rawId: string;
  type: 'public-key';
  authenticatorAttachment: 'platform';
  clientExtensionResults: Record<string, never>;
  response: { clientDataJSON: string; authenticatorData: string; signature: string };
}

export interface SoftAuthenticator {
  /** L'id della credenziale in base64url (il `response.id` delle risposte), dopo la registrazione. */
  readonly credentialId: string;
  /** La risposta di registrazione per le opzioni date, firmata per l'rpID delle opzioni e l'origine data. */
  register(options: RegistrationOptions, origin: string): RegistrationResponse;
  /** La risposta di accesso per le opzioni date; serve una registrazione prima. */
  authenticate(options: AuthenticationOptions, origin: string): AuthenticationResponse;
}

function clientData(type: 'webauthn.create' | 'webauthn.get', challenge: string, origin: string): Buffer {
  return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }), 'utf8');
}

function counterBytes(counter: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(counter, 0);
  return bytes;
}

/** La chiave pubblica COSE (EC2, ES256, P-256) dalla chiave pubblica di node:crypto. */
function coseKey(publicKey: KeyObject): Buffer {
  const jwk = publicKey.export({ format: 'jwk' });
  if (jwk.x === undefined || jwk.y === undefined) throw new Error('coseKey: chiave senza coordinate.');
  return cborEncode(
    new Map<CborValue, CborValue>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, Buffer.from(jwk.x, 'base64url')],
      [-3, Buffer.from(jwk.y, 'base64url')],
    ]),
  );
}

/** Un autenticatore software nuovo, con una credenziale sola (creata alla registrazione). */
export function createSoftAuthenticator(): SoftAuthenticator {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const credential = randomBytes(16);
  let counter = 0;
  let registered = false;

  return {
    get credentialId() {
      return b64url(credential);
    },

    register(options, origin) {
      const rpId = options.rp.id;
      if (rpId === undefined) throw new Error('register: le opzioni non hanno rp.id.');
      const credentialLength = Buffer.alloc(2);
      credentialLength.writeUInt16BE(credential.length, 0);
      const authData = Buffer.concat([
        sha256(rpId),
        Buffer.from([FLAG_UP | FLAG_UV | FLAG_AT]),
        counterBytes(counter),
        Buffer.alloc(16), // aaguid
        credentialLength,
        credential,
        coseKey(publicKey),
      ]);
      const attestation = cborEncode(
        new Map<CborValue, CborValue>([
          ['fmt', 'none'],
          ['attStmt', new Map()],
          ['authData', authData],
        ]),
      );
      registered = true;
      return {
        id: b64url(credential),
        rawId: b64url(credential),
        type: 'public-key',
        authenticatorAttachment: 'platform',
        clientExtensionResults: {},
        response: {
          clientDataJSON: b64url(clientData('webauthn.create', options.challenge, origin)),
          attestationObject: b64url(attestation),
          transports: ['internal'],
        },
      };
    },

    authenticate(options, origin) {
      if (!registered) throw new Error('authenticate: nessuna credenziale registrata.');
      const rpId = options.rpId;
      if (rpId === undefined) throw new Error('authenticate: le opzioni non hanno rpId.');
      counter += 1;
      const authData = Buffer.concat([sha256(rpId), Buffer.from([FLAG_UP | FLAG_UV]), counterBytes(counter)]);
      const data = clientData('webauthn.get', options.challenge, origin);
      const signature = sign('sha256', Buffer.concat([authData, sha256(data)]), privateKey);
      return {
        id: b64url(credential),
        rawId: b64url(credential),
        type: 'public-key',
        authenticatorAttachment: 'platform',
        clientExtensionResults: {},
        response: {
          clientDataJSON: b64url(data),
          authenticatorData: b64url(authData),
          signature: b64url(signature),
        },
      };
    },
  };
}
