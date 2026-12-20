// GET /api/health/deep (08 OPS-010): il controllo approfondito per il servizio di controllo esterno (OPS-011), con il
// token HEALTH_TOKEN nell'header x-health-token o nel parametro k; con il token giusto e ?sentry=prova lancia l'errore
// di prova di Sentry (OPS-012, OPS-T04). La logica sta in src/server/ops/health-deep.ts.
import { sentryTestError } from '@/lib/sentry-test-error';
import { createDeepHealthHandler, defaultDeepHealthSources, evaluateDeepHealth } from '@/server/ops/health-deep';

// Ogni richiesta legge il database e i certificati: niente risposta calcolata durante la build né in cache. Node.js
// per il database, pg-boss e la connessione TLS a Caddy.
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const handler = createDeepHealthHandler({
  token: () => process.env.HEALTH_TOKEN,
  evaluate: () => evaluateDeepHealth(defaultDeepHealthSources()),
  testError: () => sentryTestError('app'),
});

export async function GET(request: Request): Promise<Response> {
  return handler(request);
}
