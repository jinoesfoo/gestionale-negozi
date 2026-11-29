// Richieste HTTP grezze per gli e2e di NEG-T04 (02 NEG-T04, nota (7) del piano). Il server di Playwright ascolta su
// localhost:3000 (`next dev -H localhost`); ogni richiesta si collega lì e manda l'header Host scelto dal test, così le
// prove non dipendono dalla risoluzione dei nomi *.localhost. Il percorso parte esattamente com'è scritto: fetch e il
// `request` di Playwright passano da new URL e trasformerebbero `/n/%2e%2e/` in `/` prima di spedire. I
// reindirizzamenti non si seguono. Gli oracoli distinguono le risposte del proxy da quelle di Next.js:
// - «404 del proxy»: 404 con corpo vuoto e senza x-middleware-rewrite (la pagina 404 di Next.js ha un corpo HTML);
// - «404 nell'area»: 404 con x-middleware-rewrite uguale al percorso riscritto;
// - «403 del proxy»: 403 con corpo vuoto.
// Non si controlla l'assenza di altri header della risposta, che OPS-T09 aggiungerà.
import { request } from 'node:http';
import { expect } from '@playwright/test';

export interface RawRequest {
  /** L'header Host, per esempio `app.localhost:3000`. */
  host: string;
  /** Il percorso con la query, mandato così com'è. */
  path: string;
  method?: string;
  headers?: Readonly<Record<string, string>>;
  body?: string;
}

export interface RawReply {
  status: number;
  /** Gli header della risposta, con i nomi in minuscolo. */
  headers: Readonly<Record<string, string | string[] | undefined>>;
  body: string;
}

/** Una richiesta a localhost:3000 con l'header Host dato e il percorso esatto. */
export function rawRequest({ host, path, method = 'GET', headers = {}, body }: RawRequest): Promise<RawReply> {
  return new Promise((resolve, reject) => {
    // agent: false: una connessione per richiesta, così una connessione tenuta aperta che il server chiude non dà un
    // ECONNRESET casuale.
    const options = { host: 'localhost', port: 3000, path, method, headers: { ...headers, host }, agent: false };
    const sent = request(options, (reply) => {
      const chunks: Buffer[] = [];
      reply.on('data', (chunk: Buffer) => chunks.push(chunk));
      reply.on('error', reject);
      reply.on('end', () =>
        resolve({
          status: reply.statusCode ?? 0,
          headers: reply.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        }),
      );
    });
    sent.on('error', reject);
    if (body !== undefined) sent.write(body);
    sent.end();
  });
}

/** L'header x-middleware-rewrite della risposta, o undefined. */
export function rewriteOf(reply: RawReply): string | undefined {
  const value = reply.headers['x-middleware-rewrite'];
  return Array.isArray(value) ? value.join(', ') : value;
}

/** «404 del proxy»: il proxy ha risposto da sé, prima di qualsiasi riscrittura. */
export function expectProxyNotFound(reply: RawReply, label: string): void {
  expect(reply.status, label).toBe(404);
  expect(reply.body, `${label}: corpo`).toBe('');
  expect(rewriteOf(reply), `${label}: x-middleware-rewrite`).toBeUndefined();
}

/** «404 nell'area»: il proxy ha riscritto nel percorso dato, e lì non c'è una pagina. */
export function expectAreaNotFound(reply: RawReply, rewrite: string, label: string): void {
  expect(reply.status, label).toBe(404);
  expect(rewriteOf(reply), `${label}: x-middleware-rewrite`).toBe(rewrite);
}

/** La richiesta è arrivata nel percorso riscritto dato (lo stato dipende dalle pagine dell'area). */
export function expectArea(reply: RawReply, rewrite: string, label: string): void {
  expect(rewriteOf(reply), `${label}: x-middleware-rewrite`).toBe(rewrite);
}

/** «403 del proxy»: NEG-011. */
export function expectProxyForbidden(reply: RawReply, label: string): void {
  expect(reply.status, label).toBe(403);
  expect(reply.body, `${label}: corpo`).toBe('');
}
