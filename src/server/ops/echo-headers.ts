// GET /api/health/echo-headers (01 FON-T07b, note del piano; 02 §Instradamento, punto 1): l'endpoint della prova
// delegata da DOM-T02. Esiste solo con APP_ENV esattamente `test`; con ogni altro valore, o senza la variabile, risponde
// 404 senza corpo. Rispecchia, ciascuno con il valore ricevuto o null se manca:
// - x-middleware-subrequest, x-shop-id e x-nonce, gli header interni che Caddy toglie alle richieste (06 §Caddy);
// - x-forwarded-for, che il reverse_proxy di Caddy scrive con l'indirizzo vero di chi è collegato (06 §DNS).
// Nessun altro header della richiesta e nessun log: l'indirizzo del client è un dato personale (00 §4.2).

/** Gli header rispecchiati, nell'ordine delle chiavi del corpo. */
export const ECHOED_HEADERS = ['x-middleware-subrequest', 'x-shop-id', 'x-nonce', 'x-forwarded-for'] as const;

export interface EchoHeadersDeps {
  /** APP_ENV, letto a ogni richiesta: l'endpoint esiste solo con `test` esatto. */
  appEnv: () => string | undefined;
}

/** Il gestore di GET /api/health/echo-headers. */
export function createEchoHeadersHandler(deps: EchoHeadersDeps): (request: Request) => Response {
  return (request) => {
    if (deps.appEnv() !== 'test') {
      return new Response(null, { status: 404 });
    }
    const body = Object.fromEntries(ECHOED_HEADERS.map((name) => [name, request.headers.get(name)]));
    return Response.json(body, { headers: { 'cache-control': 'no-store' } });
  };
}
