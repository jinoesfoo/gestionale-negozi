import { describe, expect, it } from 'vitest';
import {
  contentSecurityPolicy,
  securityHeaders,
  sentryIngestOrigin,
  storageOrigin,
} from '@/server/ops/security-headers';

// Le intestazioni di sicurezza delle risposte (08 OPS-040 e §Intestazioni di sicurezza; OPS-T09, note del piano e
// esito del [VERIFICA]): src/server/ops/security-headers.ts prepara i valori, senza leggere process.env da sé (riceve
// l'ambiente come argomento) e senza import dell'SDK di S3 o di Sentry, perché lo usa il proxy a ogni richiesta.
// - La CSP della specifica, con il nonce della richiesta; `'unsafe-eval'` solo con NODE_ENV=development (React in
//   sviluppo usa eval, guida di Next.js 16.4.6); nessun jolly e nessuno schema intero (`https:`) fra le sorgenti.
// - img-src: l'origine degli indirizzi dell'archivio, come li costruisce l'SDK S3 (src/server/storage/s3.ts):
//   `<S3_BUCKET>.<host di S3_ENDPOINT>` per i nomi dei fornitori, l'origine di S3_ENDPOINT per localhost e gli
//   indirizzi IP (stile path); niente se manca una delle due variabili.
// - connect-src: l'origine del DSN di Sentry, dove l'SDK del browser manda gli eventi; niente con il segnaposto
//   dell'avvio iniziale, senza DSN o con un valore che non è un indirizzo http(s).
// - Le altre tre: X-Content-Type-Options, Referrer-Policy e Permissions-Policy (fotocamera, microfono e posizione
//   spenti; le passkey restano permesse, perché publickey-credentials-* non compaiono).

const NONCE = 'q83vEjRWeJCrze8SNFZ4kA==';
const DSN = 'https://chiave-finta-ops-t09@o4500000000000001.ingest.de.sentry.io/4500000000000002';
const SENTRY_ORIGIN = 'https://o4500000000000001.ingest.de.sentry.io';
const S3_PROVIDER = { S3_ENDPOINT: 'https://s3.eu-central-003.backblazeb2.com', S3_BUCKET: 'negozi-prova' };
const S3_PROVIDER_ORIGIN = 'https://negozi-prova.s3.eu-central-003.backblazeb2.com';
const STRIPE = 'https://checkout.stripe.com https://billing.stripe.com https://invoice.stripe.com';

const PRODUCTION = { NODE_ENV: 'production', SENTRY_DSN: DSN, ...S3_PROVIDER } as const;

/** Le direttive della CSP, nell'ordine, ciascuna con le sue sorgenti. */
function directives(policy: string): [string, string[]][] {
  return policy.split(';').map((part) => {
    const [name = '', ...sources] = part.trim().split(/\s+/);
    return [name, sources];
  });
}

describe('src/server/ops/security-headers.ts: la CSP (OPS-040)', () => {
  it('OPS-040: in produzione la CSP è quella della specifica, con il nonce, l’archivio in img-src e Sentry in connect-src', () => {
    expect(contentSecurityPolicy(NONCE, PRODUCTION)).toBe(
      [
        "default-src 'self'",
        `script-src 'self' 'nonce-${NONCE}' 'strict-dynamic'`,
        "style-src 'self' 'unsafe-inline'",
        `img-src 'self' data: blob: ${S3_PROVIDER_ORIGIN}`,
        `connect-src 'self' ${SENTRY_ORIGIN}`,
        "frame-ancestors 'none'",
        "base-uri 'self'",
        `form-action 'self' ${STRIPE}`,
      ].join('; '),
    );
  });

  it("OPS-040: 'unsafe-eval' si aggiunge a script-src solo con NODE_ENV=development", () => {
    const scriptSrc = (env: Record<string, string | undefined>) =>
      directives(contentSecurityPolicy(NONCE, env)).find(([name]) => name === 'script-src')?.[1];
    expect(scriptSrc({ ...PRODUCTION, NODE_ENV: 'development' })).toEqual([
      "'self'",
      `'nonce-${NONCE}'`,
      "'strict-dynamic'",
      "'unsafe-eval'",
    ]);
    for (const nodeEnv of ['production', 'test', undefined, 'Development', '']) {
      expect(scriptSrc({ ...PRODUCTION, NODE_ENV: nodeEnv }), `NODE_ENV=${String(nodeEnv)}`).toEqual([
        "'self'",
        `'nonce-${NONCE}'`,
        "'strict-dynamic'",
      ]);
    }
  });

  it('OPS-040: senza Sentry (segnaposto, DSN assente o vuoto) connect-src è solo self; senza archivio img-src è self, data: e blob:', () => {
    for (const dsn of ['placeholder-sentry-dsn', undefined, '']) {
      const policy = contentSecurityPolicy(NONCE, { ...PRODUCTION, SENTRY_DSN: dsn });
      expect(directives(policy), `SENTRY_DSN=${String(dsn)}`).toContainEqual(['connect-src', ["'self'"]]);
    }
    for (const missing of ['S3_ENDPOINT', 'S3_BUCKET']) {
      const policy = contentSecurityPolicy(NONCE, { ...PRODUCTION, [missing]: undefined });
      expect(directives(policy), `senza ${missing}`).toContainEqual(['img-src', ["'self'", 'data:', 'blob:']]);
    }
  });

  it('OPS-040: in sviluppo e nei test (archivio su 127.0.0.1, DSN segnaposto) img-src ha l’origine dell’endpoint', () => {
    const policy = contentSecurityPolicy(NONCE, {
      NODE_ENV: 'development',
      SENTRY_DSN: 'placeholder-sentry-dsn',
      S3_ENDPOINT: 'http://127.0.0.1:9000',
      S3_BUCKET: 'app-dev',
    });
    expect(directives(policy)).toContainEqual(['img-src', ["'self'", 'data:', 'blob:', 'http://127.0.0.1:9000']]);
    expect(directives(policy)).toContainEqual(['connect-src', ["'self'"]]);
  });

  it('OPS-040: nessuna sorgente jolly o di solo schema, nessun unsafe-inline negli script, frame-ancestors none e le sole origini di Stripe in form-action', () => {
    for (const nodeEnv of ['production', 'development']) {
      const parsed = directives(contentSecurityPolicy(NONCE, { ...PRODUCTION, NODE_ENV: nodeEnv }));
      for (const [name, sources] of parsed) {
        for (const source of sources) {
          expect(source, `${name}: ${source}`).not.toContain('*');
          expect(source, `${name}: ${source}`).not.toMatch(/^(https?|wss?):$/);
        }
      }
      expect(parsed.find(([name]) => name === 'script-src')?.[1]).not.toContain("'unsafe-inline'");
      expect(parsed).toContainEqual(['frame-ancestors', ["'none'"]]);
      expect(parsed).toContainEqual(['form-action', ["'self'", ...STRIPE.split(' ')]]);
      expect(parsed.map(([name]) => name)).toEqual([
        'default-src',
        'script-src',
        'style-src',
        'img-src',
        'connect-src',
        'frame-ancestors',
        'base-uri',
        'form-action',
      ]);
    }
  });

  it('OPS-040: il nonce entra solo se è base64 (16 byte del proxy): un valore con spazi, apici o punto e virgola fa fallire', () => {
    expect(contentSecurityPolicy('AAAAAAAAAAAAAAAAAAAAAA==', PRODUCTION)).toContain("'nonce-AAAAAAAAAAAAAAAAAAAAAA=='");
    for (const bad of ['', 'abc def', "abc'", 'abc;script-src *', 'abc\ndef']) {
      expect(() => contentSecurityPolicy(bad, PRODUCTION), JSON.stringify(bad)).toThrow();
    }
  });
});

describe('src/server/ops/security-headers.ts: gli host di Sentry e dell’archivio (OPS-040)', () => {
  it('OPS-040: l’host di Sentry è l’origine del DSN, senza chiave né progetto', () => {
    expect(sentryIngestOrigin(DSN)).toBe(SENTRY_ORIGIN);
    expect(sentryIngestOrigin('https://chiave@sentry.example.com:9000/42')).toBe('https://sentry.example.com:9000');
  });

  it('OPS-040: nessun host di Sentry con il segnaposto, senza DSN, con un valore vuoto o che non è un indirizzo http(s)', () => {
    for (const dsn of [
      'placeholder-sentry-dsn',
      'placeholder',
      undefined,
      '',
      'non è un indirizzo',
      'ftp://a@b.example/1',
    ]) {
      expect(sentryIngestOrigin(dsn), String(dsn)).toBeNull();
    }
  });

  it('OPS-040: l’archivio di un fornitore si chiama <bucket>.<host dell’endpoint>, porta compresa e senza percorso', () => {
    expect(storageOrigin(S3_PROVIDER.S3_ENDPOINT, S3_PROVIDER.S3_BUCKET)).toBe(S3_PROVIDER_ORIGIN);
    expect(storageOrigin('https://fsn1.your-objectstorage.com:8443/', 'archivio')).toBe(
      'https://archivio.fsn1.your-objectstorage.com:8443',
    );
    expect(storageOrigin('https://S3.Example-Storage.EU', 'negozi')).toBe('https://negozi.s3.example-storage.eu');
  });

  it('OPS-040: con localhost e con gli indirizzi IP (stile path) l’archivio è l’origine dell’endpoint', () => {
    expect(storageOrigin('http://127.0.0.1:9000', 'app-dev')).toBe('http://127.0.0.1:9000');
    expect(storageOrigin('http://localhost:9000', 'app-dev')).toBe('http://localhost:9000');
    expect(storageOrigin('http://[::1]:9000', 'app-dev')).toBe('http://[::1]:9000');
  });

  it('OPS-040: nessun archivio se manca l’endpoint o il bucket, o se l’endpoint non è un indirizzo http(s)', () => {
    for (const [endpoint, bucket] of [
      [undefined, 'app-dev'],
      ['https://s3.example.eu', undefined],
      ['', ''],
      ['non è un indirizzo', 'app-dev'],
      ['ftp://s3.example.eu', 'app-dev'],
    ] as const) {
      expect(storageOrigin(endpoint, bucket), `${String(endpoint)} ${String(bucket)}`).toBeNull();
    }
  });
});

describe('src/server/ops/security-headers.ts: le intestazioni della risposta (OPS-040)', () => {
  it('OPS-040: CSP, X-Content-Type-Options, Referrer-Policy e Permissions-Policy, e nient’altro', () => {
    expect(Object.fromEntries(securityHeaders(NONCE, PRODUCTION))).toStrictEqual({
      'content-security-policy': contentSecurityPolicy(NONCE, PRODUCTION),
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin-when-cross-origin',
      'permissions-policy': 'camera=(), microphone=(), geolocation=()',
    });
  });

  it('OPS-040: Permissions-Policy non tocca le passkey (publickey-credentials-get e -create restano permesse)', () => {
    const policy = new Map(securityHeaders(NONCE, PRODUCTION)).get('permissions-policy') ?? '';
    expect(policy).not.toContain('publickey-credentials');
  });
});
