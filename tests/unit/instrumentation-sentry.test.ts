import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onRequestError, register } from '@/instrumentation';

// Sentry nel server dell'app (08 OPS-012 e §Sentry; OPS-T04, note del piano del 17/12/2026, «Esito delle verifiche su
// Sentry» e «Scelte su Sentry», App). register() di src/instrumentation.ts, nel runtime Node.js e fuori da `next
// build`, avvia Sentry (initServerSentry con l'ambiente del processo) dopo startApp(), che ha già validato l'ambiente.
// Con Turbopack la build non avvolge pagine e route: gli errori del server arrivano a Sentry da onRequestError, che
// passa i suoi argomenti a captureRequestError di @sentry/nextjs. L'avvio vero dell'app lo provano
// tests/unit/instrumentation.test.ts e i test di sentry-server.

const mocks = vi.hoisted(() => ({
  order: [] as string[],
  initServerSentry: vi.fn(),
  captureRequestError: vi.fn(async () => undefined),
}));
vi.mock('@/instrumentation-node', () => ({
  startApp: async () => {
    mocks.order.push('startApp');
  },
}));
vi.mock('@/lib/sentry-server', () => ({
  initServerSentry: (env: Record<string, string | undefined>) => {
    mocks.order.push('initServerSentry');
    mocks.initServerSentry(env);
    return true;
  },
}));
vi.mock('@sentry/nextjs', () => ({ captureRequestError: mocks.captureRequestError }));

beforeEach(() => {
  mocks.order.length = 0;
  mocks.initServerSentry.mockClear();
  mocks.captureRequestError.mockClear();
  vi.stubEnv('NEXT_PHASE', undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('Sentry in src/instrumentation.ts', () => {
  it('OPS-012: nel runtime Node.js avvia Sentry con l’ambiente del processo, dopo startApp()', async () => {
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    await register();
    expect(mocks.order).toEqual(['startApp', 'initServerSentry']);
    expect(mocks.initServerSentry).toHaveBeenCalledWith(process.env);
  });

  it('OPS-012: durante `next build` e fuori dal runtime Node.js non avvia Sentry', async () => {
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    vi.stubEnv('NEXT_PHASE', 'phase-production-build');
    await register();
    vi.stubEnv('NEXT_PHASE', undefined);
    vi.stubEnv('NEXT_RUNTIME', 'edge');
    await register();
    expect(mocks.order).toEqual([]);
  });

  it('OPS-012: onRequestError passa errore, richiesta e contesto a captureRequestError', async () => {
    const error = new Error('errore della pagina');
    const request = { path: '/n/negozio-a', method: 'GET', headers: {} };
    const context = { routerKind: 'App Router', routePath: '/n/[slug]', routeType: 'render' };
    await onRequestError(
      error,
      request as Parameters<typeof onRequestError>[1],
      context as Parameters<typeof onRequestError>[2],
    );
    expect(mocks.captureRequestError).toHaveBeenCalledWith(error, request, context);
  });
});
