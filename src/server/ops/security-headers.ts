// Le intestazioni di sicurezza delle risposte (08 OPS-040 e §Intestazioni di sicurezza; OPS-T09, note del piano e esito
// del [VERIFICA]). Le mette src/proxy.ts su ogni strada che prosegue; questo modulo prepara solo i valori. Non legge
// process.env da sé (l'ambiente arriva come argomento, letto dal proxy a ogni richiesta: FON-002) e non importa gli SDK
// di S3 o di Sentry, perché gira a ogni richiesta.
// - CSP con il nonce della richiesta, che Next.js legge dall'header della richiesta e mette sui suoi script;
//   `'strict-dynamic'` lascia caricare gli script che quelli con il nonce aggiungono. `'unsafe-eval'` solo con
//   NODE_ENV=development, perché React in sviluppo usa eval (guida della CSP di Next.js 16.4.6).
// - img-src: l'origine degli indirizzi dell'archivio, come li costruisce l'SDK S3 (src/server/storage/s3.ts).
// - connect-src: l'origine del DSN di Sentry, dove l'SDK del browser manda gli eventi (la chiave e il progetto restano
//   fuori: nell'intestazione c'è solo l'host).
// - form-action: le pagine di Stripe dove portano i moduli del Checkout, del portale clienti e delle fatture.
// - Le altre tre: niente sniffing del tipo, referrer solo con l'origine verso gli altri siti, fotocamera, microfono e
//   posizione spenti. Le passkey restano permesse: publickey-credentials-* non compaiono.

import { isIP } from 'node:net';
// La stessa regola del segnaposto che usa il meta del DSN nel layout (src/lib/sentry-config.ts): così Sentry parte nel
// browser solo quando la CSP ammette i suoi invii (nota della revisione di OPS-T09). env.ts non legge l'ambiente quando
// si carica: contiene solo gli schemi.
import { isPlaceholder } from '@/config/env';

/** Le variabili d'ambiente che servono alle intestazioni. */
export type SecurityHeadersEnv = Readonly<Record<string, string | undefined>>;

/** Il nonce del proxy: 16 byte in base64. Qualunque altro carattere potrebbe aprire o chiudere una direttiva. */
const NONCE_RE = /^[A-Za-z0-9+/]+={0,2}$/;

/** Le pagine di Stripe dove portano i moduli (Checkout, portale clienti, fatture ospitate). */
const STRIPE_FORM_ACTIONS = ['https://checkout.stripe.com', 'https://billing.stripe.com', 'https://invoice.stripe.com'];

/** L'origine http(s) di un indirizzo, o null se non è un indirizzo http(s). */
function httpOrigin(value: string): URL | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
}

/**
 * L'origine dove l'SDK di Sentry del browser manda gli eventi: protocollo, host e porta del DSN. Null con il segnaposto
 * dell'avvio iniziale, senza DSN o con un valore che non è un indirizzo http(s).
 */
export function sentryIngestOrigin(dsn: string | undefined): string | null {
  if (dsn === undefined || dsn === '' || isPlaceholder(dsn)) return null;
  return httpOrigin(dsn)?.origin ?? null;
}

/**
 * L'origine degli indirizzi dell'archivio dei file. Stile path (l'origine dell'endpoint) quando l'host è localhost o un
 * indirizzo IP, come fa src/server/storage/s3.ts; altrimenti `<bucket>.<host dell'endpoint>`, porta compresa. Null se
 * manca una delle due variabili o se l'endpoint non è un indirizzo http(s).
 */
export function storageOrigin(endpoint: string | undefined, bucket: string | undefined): string | null {
  if (!endpoint || !bucket) return null;
  const url = httpOrigin(endpoint);
  if (url === null) return null;
  const host = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname;
  if (host === 'localhost' || isIP(host) !== 0) return url.origin;
  return httpOrigin(`${url.protocol}//${bucket}.${url.host}`)?.origin ?? null;
}

/** La Content-Security-Policy di una risposta, con il nonce della sua richiesta. Lancia se il nonce non è base64. */
export function contentSecurityPolicy(nonce: string, env: SecurityHeadersEnv): string {
  if (!NONCE_RE.test(nonce)) {
    throw new Error('Nonce della CSP non valido: atteso base64.');
  }
  const scripts = ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'"];
  if (env.NODE_ENV === 'development') scripts.push("'unsafe-eval'");
  const images = ["'self'", 'data:', 'blob:'];
  const storage = storageOrigin(env.S3_ENDPOINT, env.S3_BUCKET);
  if (storage !== null) images.push(storage);
  const connections = ["'self'"];
  const sentry = sentryIngestOrigin(env.SENTRY_DSN);
  if (sentry !== null) connections.push(sentry);
  return [
    "default-src 'self'",
    `script-src ${scripts.join(' ')}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src ${images.join(' ')}`,
    `connect-src ${connections.join(' ')}`,
    "frame-ancestors 'none'",
    "base-uri 'self'",
    `form-action 'self' ${STRIPE_FORM_ACTIONS.join(' ')}`,
  ].join('; ');
}

/** Le quattro intestazioni di sicurezza di una risposta, come coppie [nome, valore] con il nome in minuscolo. */
export function securityHeaders(nonce: string, env: SecurityHeadersEnv): [string, string][] {
  return [
    ['content-security-policy', contentSecurityPolicy(nonce, env)],
    ['x-content-type-options', 'nosniff'],
    ['referrer-policy', 'strict-origin-when-cross-origin'],
    ['permissions-policy', 'camera=(), microphone=(), geolocation=()'],
  ];
}
