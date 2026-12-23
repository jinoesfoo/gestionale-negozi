import { APIError } from 'better-auth/api';
import {
  getAccessFallbackHTTPStatus,
  isHTTPAccessFallbackError,
} from 'next/dist/client/components/http-access-fallback/http-access-fallback';
import { getRedirectStatusCodeFromError, getURLFromRedirectError } from 'next/dist/client/components/redirect';
import { isRedirectError } from 'next/dist/client/components/redirect-error';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { denialApiError, denialResponse, resolveShopAccess, throwDenial } from '@/server/auth/access';

// Il rifiuto delle condizioni da accettare in src/server/auth/access.ts (08 OPS-048; 03 §requireShopAccess, passo 4;
// OPS-T11, note del piano e piano rivisto del 23/12/2026). Nella tabella dei rifiuti (una sola, DENIALS) si aggiunge
// terms_required:
// - route (denialResponse) ed endpoint di Better Auth (denialApiError): 403 { code: 'TERMS_REQUIRED', message } con un
//   messaggio italiano non vuoto, uguale nei due;
// - pagine e azioni server (throwDenial): redirect 307 a /n/<slug>/condizioni per ogni ruolo (la pagina mostra al
//   titolare il testo con le caselle e a responsabile e contabile «chiedi al titolare»), anche con loginNext, che vale
//   solo per il login e l'attivazione.
// L'opzione allowTermsPending non si combina con allowClosed (03 §requireShopAccess): resolveShopAccess rifiuta la
// combinazione con un errore che nomina le due opzioni, prima di leggere la sessione o il database (qui non c'è un
// database: un errore diverso vuol dire che la funzione è andata oltre).
// Le prove degli altri rifiuti stanno in access.test.ts (ACC-T05). In fase test il rifiuto e l'opzione non esistono:
// le prove falliscono sui valori attesi.

async function responseBody(response: Response): Promise<{ code: unknown; message: unknown }> {
  return (await response.json()) as { code: unknown; message: unknown };
}

/** L'errore lanciato dalla funzione, oppure undefined se non lancia. */
function caught(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
}

/** Indirizzo e stato di un redirect() di Next.js, oppure null se l'errore non è un redirect. */
function redirectOf(error: unknown): { url: string; status: number } | null {
  if (!isRedirectError(error)) return null;
  return { url: getURLFromRedirectError(error), status: getRedirectStatusCodeFromError(error) };
}

describe('terms_required nella tabella dei rifiuti', () => {
  it('OPS-048: route, terms_required → 403 TERMS_REQUIRED in JSON con un messaggio italiano', async () => {
    const response = denialResponse('terms_required');
    expect(response).toBeInstanceOf(Response);
    expect(response.status).toBe(403);
    expect(response.headers.get('content-type')).toMatch(/^application\/json/);
    const body = await responseBody(response);
    expect(body).toEqual({ code: 'TERMS_REQUIRED', message: expect.stringMatching(/condizioni/i) });
  });

  it('OPS-048: endpoint di Better Auth, terms_required → 403 TERMS_REQUIRED con lo stesso corpo della route', async () => {
    const error = denialApiError('terms_required');
    expect(error).toBeInstanceOf(APIError);
    expect(error.statusCode).toBe(403);
    expect(error.body).toEqual(await responseBody(denialResponse('terms_required')));
  });
});

describe('throwDenial con terms_required', () => {
  beforeAll(() => {
    vi.stubEnv('__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS', 'true');
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it('OPS-048: terms_required → redirect 307 a /n/<slug>/condizioni, non notFound() né forbidden()', () => {
    const error = caught(() => throwDenial('terms_required', 'bottega-rossi'));
    expect(redirectOf(error)).toEqual({ url: '/n/bottega-rossi/condizioni', status: 307 });
    expect(isHTTPAccessFallbackError(error) ? getAccessFallbackHTTPStatus(error) : null).toBeNull();
  });

  it.each(['/esporta', '/registro'] as const)(
    'OPS-048: con loginNext %s terms_required porta comunque a /n/<slug>/condizioni',
    (loginNext) => {
      expect(redirectOf(caught(() => throwDenial('terms_required', 'ferramenta-verdi', loginNext)))).toEqual({
        url: '/n/ferramenta-verdi/condizioni',
        status: 307,
      });
    },
  );
});

describe('allowTermsPending con allowClosed', () => {
  it('OPS-048: resolveShopAccess rifiuta allowTermsPending insieme ad allowClosed, prima di leggere sessione e database', async () => {
    const headers = new Headers({ host: 'app.localhost:3000' });
    await expect(
      resolveShopAccess(headers, 'bottega-rossi', { allowClosed: true, allowTermsPending: true }),
    ).rejects.toThrow(/allowTermsPending.*allowClosed|allowClosed.*allowTermsPending/);
  });
});
