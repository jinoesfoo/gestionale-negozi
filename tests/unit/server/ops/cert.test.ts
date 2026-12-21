import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createNetServer, type AddressInfo, type Server as NetServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSecureContext, createServer as createTlsServer, type Server as TlsServer } from 'node:tls';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { certificateExpiry } from '@/server/ops/cert';

// Il lettore dei certificati di src/server/ops/cert.ts (07 ADM-009 e §Letture, 08 OPS-010; ADM-T07, note (4) e (6) del
// piano). certificateExpiry(sni, { host, port, timeoutMs }) apre una connessione TLS con l'SNI indicato e restituisce la
// data di scadenza del certificato presentato, oppure rifiuta con un errore, mai con una data. Il server di prova
// presenta tre certificati autofirmati creati qui con openssl (Node non sa crearli da sé), con scadenze diverse: quello
// della radice per SNI {{DOMINIO}}, il jolly *.{{DOMINIO}} per gli altri nomi, e un terzo, predefinito, a chi non manda
// l'SNI. Un certificato autofirmato non è valido per Node: la lettura riesce solo senza la verifica della catena
// (rejectUnauthorized: false, nota (4)), come serve con un certificato scaduto o con il nome `caddy`.

const DOMAIN = 'negozi-prova.test';
const DAY_MS = 86_400_000;

interface Pair {
  readonly key: Buffer;
  readonly cert: Buffer;
  readonly expiresAt: Date;
}

let workDir: string;
let root: Pair;
let wildcard: Pair;
let fallback: Pair;
let tls: TlsServer;
let tlsPort: number;
const requestedNames: string[] = [];

/** Un certificato autofirmato per `name`, valido `days` giorni, con la sua scadenza letta dal file. */
function selfSigned(label: string, name: string, days: number): Pair {
  const keyFile = join(workDir, `${label}.key`);
  const certFile = join(workDir, `${label}.pem`);
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-keyout',
      keyFile,
      '-out',
      certFile,
      '-days',
      String(days),
      '-subj',
      `/CN=${name}`,
      '-addext',
      `subjectAltName=DNS:${name}`,
    ],
    { stdio: 'pipe' },
  );
  const cert = readFileSync(certFile);
  return { key: readFileSync(keyFile), cert, expiresAt: new Date(new X509Certificate(cert).validTo) };
}

function listen(server: NetServer | TlsServer): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
}

function close(server: NetServer | TlsServer): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

function openConnections(server: NetServer | TlsServer): Promise<number> {
  return new Promise((resolve, reject) => {
    server.getConnections((error, count) => (error ? reject(error) : resolve(count)));
  });
}

beforeAll(async () => {
  workDir = mkdtempSync(join(tmpdir(), 'cert-test-'));
  root = selfSigned('root', DOMAIN, 30);
  wildcard = selfSigned('wildcard', `*.${DOMAIN}`, 90);
  fallback = selfSigned('fallback', 'predefinito.invalid', 10);
  const contexts = {
    root: createSecureContext({ key: root.key, cert: root.cert }),
    wildcard: createSecureContext({ key: wildcard.key, cert: wildcard.cert }),
  };
  tls = createTlsServer({
    key: fallback.key,
    cert: fallback.cert,
    SNICallback: (servername, callback) => {
      requestedNames.push(servername);
      callback(null, servername === DOMAIN ? contexts.root : contexts.wildcard);
    },
  });
  tlsPort = await listen(tls);
});

afterAll(async () => {
  await close(tls);
  rmSync(workDir, { recursive: true, force: true });
});

describe('certificateExpiry (src/server/ops/cert.ts)', () => {
  it('ADM-009 OPS-010: i tre certificati di prova hanno scadenze diverse (controllo positivo della preparazione)', () => {
    const times = [root, wildcard, fallback].map((pair) => pair.expiresAt.getTime());
    expect(new Set(times).size).toBe(3);
    expect(wildcard.expiresAt.getTime() - root.expiresAt.getTime()).toBeGreaterThan(50 * DAY_MS);
  });

  it('ADM-009 OPS-010: con SNI {{DOMINIO}} restituisce la scadenza del certificato della radice, con SNI app.{{DOMINIO}} quella del jolly; l’SNI arriva al server e la connessione si chiude', async () => {
    requestedNames.length = 0;
    const options = { host: '127.0.0.1', port: tlsPort, timeoutMs: 5_000 };

    const rootExpiry = await certificateExpiry(DOMAIN, options);
    expect(rootExpiry).toBeInstanceOf(Date);
    expect(rootExpiry.toISOString()).toBe(root.expiresAt.toISOString());

    const wildcardExpiry = await certificateExpiry(`app.${DOMAIN}`, options);
    expect(wildcardExpiry).toBeInstanceOf(Date);
    expect(wildcardExpiry.toISOString()).toBe(wildcard.expiresAt.toISOString());

    expect(requestedNames).toEqual([DOMAIN, `app.${DOMAIN}`]);
    // Letta la scadenza, il lettore chiude la connessione: il server non resta con connessioni aperte.
    await vi.waitFor(async () => expect(await openConnections(tls)).toBe(0), { timeout: 2_000 });
  });

  it('ADM-009 OPS-010: senza host né porta si collega a caddy:443 (nota (4)): nelle prove `caddy` non esiste, quindi rifiuta con un errore che nomina caddy:443 e l’SNI', async () => {
    // Dalla revisione di ADM-T07: i valori predefiniti sono quelli che usano la pagina Sistema e /api/health/deep.
    const reading = certificateExpiry(DOMAIN, { timeoutMs: 500 });
    await expect(reading).rejects.toBeInstanceOf(Error);
    await expect(reading).rejects.toThrow(`caddy:443 con SNI ${DOMAIN}`);
  });

  it('ADM-009 OPS-010: con la porta chiusa rifiuta con un errore e non restituisce una data', async () => {
    const probe = createNetServer();
    const closedPort = await listen(probe);
    await close(probe);
    await expect(
      certificateExpiry(DOMAIN, { host: '127.0.0.1', port: closedPort, timeoutMs: 2_000 }),
    ).rejects.toBeInstanceOf(Error);
  });

  it('ADM-009 OPS-010: con un server che accetta la connessione e non risponde rifiuta allo scadere di timeoutMs e chiude la connessione', async () => {
    const sockets: Socket[] = [];
    let closed = 0;
    const silent = createNetServer((socket) => {
      sockets.push(socket);
      socket.on('error', () => undefined);
      socket.on('close', () => {
        closed += 1;
      });
      // Legge e scarta il saluto TLS senza mai rispondere: così vede anche la chiusura dall'altra parte.
      socket.resume();
    });
    const port = await listen(silent);
    try {
      const started = Date.now();
      await expect(certificateExpiry(DOMAIN, { host: '127.0.0.1', port, timeoutMs: 300 })).rejects.toBeInstanceOf(
        Error,
      );
      expect(Date.now() - started).toBeLessThan(3_000);
      expect(sockets).toHaveLength(1);
      // Allo scadere del tempo il lettore chiude la sua parte: la connessione non resta appesa.
      await vi.waitFor(() => expect(closed).toBe(1), { timeout: 2_000 });
    } finally {
      for (const socket of sockets) socket.destroy();
      await close(silent);
    }
  });

  it('ADM-009 OPS-010: con un server che non parla TLS rifiuta con un errore e non restituisce una data', async () => {
    const plain = createNetServer((socket) => {
      socket.on('error', () => undefined);
      socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    });
    const port = await listen(plain);
    try {
      await expect(certificateExpiry(DOMAIN, { host: '127.0.0.1', port, timeoutMs: 2_000 })).rejects.toBeInstanceOf(
        Error,
      );
    } finally {
      await close(plain);
    }
  });
});
