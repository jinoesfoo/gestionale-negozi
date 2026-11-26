// GET /api/health/echo-headers (01 FON-T07b): endpoint di prova, solo con APP_ENV=test, su ogni host (02 §Instradamento,
// punto 1). La logica sta in src/server/ops/echo-headers.ts.
import { createEchoHeadersHandler } from '@/server/ops/echo-headers';

// Ogni richiesta legge i suoi header: mai una risposta calcolata durante la build. Con 'force-static' Next passerebbe
// alla route header vuoti, e la prova esterna passerebbe per errore.
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const handler = createEchoHeadersHandler({ appEnv: () => process.env.APP_ENV });

export async function GET(request: Request): Promise<Response> {
  return handler(request);
}
