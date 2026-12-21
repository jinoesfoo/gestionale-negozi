// L'indirizzo e lo user-agent della richiesta per le righe del registro a livello di utente (03 §Registro delle azioni
// a livello di utente; ACC-T03): dagli header del contesto dell'endpoint, o da quelli della richiesta HTTP. Caddy
// sovrascrive X-Forwarded-For con l'indirizzo del client (03 §Better Auth); senza header i valori sono nulli.

interface HeaderSource {
  headers?: Headers | undefined;
  request?: Request | undefined;
}

export interface RequestMeta {
  ip: string | null;
  userAgent: string | null;
}

/** L'header della richiesta: prima quelli del contesto, poi quelli della richiesta HTTP. */
export function requestHeader(ctx: HeaderSource | null | undefined, name: string): string | null {
  return ctx?.headers?.get(name) ?? ctx?.request?.headers.get(name) ?? null;
}

/** Indirizzo (il primo di X-Forwarded-For) e user-agent della richiesta. */
export function requestMeta(ctx: HeaderSource | null | undefined): RequestMeta {
  const forwarded = requestHeader(ctx, 'x-forwarded-for');
  const ip = forwarded?.split(',')[0]?.trim() || null;
  return { ip, userAgent: requestHeader(ctx, 'user-agent') };
}
