import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RootLayout from '@/app/layout';

// Il layout radice e Sentry nel browser (08 OPS-012 e §Sentry; 01, SENTRY_DSN; OPS-T04, note del piano del 17/12/2026,
// «Scelte su Sentry», Browser). Un'unica immagine serve test e prod, e il pacchetto del browser non contiene il DSN:
// il layout scrive i meta sentry-dsn, sentry-environment e sentry-release all'ora della richiesta (await connection()
// di next/server, così la pagina non si calcola durante la build), solo se SENTRY_DSN non è un segnaposto. La lingua
// e i figli restano come prima.

const mocks = vi.hoisted(() => ({ connection: vi.fn(async () => undefined) }));
vi.mock('next/server', () => ({ connection: mocks.connection }));

const DSN = 'https://chiavepubblica@o123.ingest.de.sentry.io/456';

/** L'HTML del layout con un figlio riconoscibile. */
async function render(): Promise<string> {
  const element = await RootLayout({ children: createElement('p', null, 'contenuto della pagina') });
  return renderToStaticMarkup(element);
}

beforeEach(() => {
  mocks.connection.mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('layout radice (src/app/layout.tsx)', () => {
  it('OPS-012: con un DSN vero scrive i meta di Sentry per il browser, all’ora della richiesta', async () => {
    vi.stubEnv('SENTRY_DSN', DSN);
    vi.stubEnv('APP_ENV', 'prod');
    vi.stubEnv('APP_VERSION', 'v1.2.3');
    const html = await render();
    expect(mocks.connection).toHaveBeenCalled();
    expect(html).toContain(`<meta name="sentry-dsn" content="${DSN}"/>`);
    expect(html).toContain('<meta name="sentry-environment" content="prod"/>');
    expect(html).toContain('<meta name="sentry-release" content="v1.2.3"/>');
    expect(html).toContain('<html lang="it">');
    expect(html).toContain('<p>contenuto della pagina</p>');
  });

  it('OPS-012: con il segnaposto di SENTRY_DSN non scrive nessun meta di Sentry', async () => {
    vi.stubEnv('SENTRY_DSN', 'placeholder-sentry-dsn');
    vi.stubEnv('APP_ENV', 'dev');
    const html = await render();
    expect(html).not.toContain('sentry-');
    expect(html).toContain('<p>contenuto della pagina</p>');
  });
});
