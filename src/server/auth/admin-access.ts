// Il controllo d'accesso al pannello dell'amministratore della piattaforma (07 §Area e accesso, ADM-001, ADM-002,
// ADM-011; 03 ACC-003, ACC-007; ADM-T01, nota (7) del piano). Ogni pagina, route e azione server sotto src/app/x-admin/
// chiama requireAdmin da sé (il layout non è un confine di sicurezza: lo controlla
// tests/architecture/access-boundary.test.ts), tranne la pagina di login e quella di registrazione della passkey.
// - decideAdminAccess, funzione pura, nell'ordine di 07: (1) host diverso da admin → not_found; (2) sessione assente o
//   nata su un altro host → not_found; (3) sessione scaduta (ACC-007) → expired, cioè il login; sessione enrollment →
//   passkey_required; (4) platform_admin_since nulla → not_found (come is_platform_admin falso); kind diverso da
//   passkey, passkeyId nullo, passkey mancante o creata non dopo la nomina → passkey_required; altrimenti ok.
// - resolveAdminAccess(headers) esegue i passi sul database e restituisce { ok: true, ctx } oppure { ok: false, denial
//   }, senza mai lanciare le funzioni di Next: con un host diverso da admin non legge la sessione (così non la tocca);
//   la sessione la legge readHostSession(headers, 'admin') e le due date una sola query (adminPasskeyDates).
// - requireAdmin() per pagine e azioni server (notFound(), redirect('/accedi'), forbidden()) e requireAdmin(request)
//   per i route handler: il contesto oppure la Response del rifiuto (`if (access instanceof Response) return access;`).
import { headers as requestHeaders } from 'next/headers';
import { forbidden, notFound, redirect } from 'next/navigation';
import { adminPasskeyDates } from '@/server/db/auth-counters';
import { type AppSessionAbsence, isAdminHost, readHostSession } from './access';
import { isCreatedAfter } from './factor-rules';

/** I rifiuti di requireAdmin. */
export type AdminDenial = 'not_found' | 'expired' | 'passkey_required';

export interface AdminAccessInput {
  /** L'header Host è quello del pannello. */
  adminHost: boolean;
  /** La sessione valida nata su admin, oppure il motivo dell'assenza (readHostSession). */
  session:
    { ok: true; userId: string; kind: string; passkeyId: string | null } | { ok: false; reason: AppSessionAbsence };
  /** platform_admin_since dell'utente e createdAt della passkey della sessione (per id e utente); null se mancano. */
  nomination?: { since: Date | null; passkeyCreatedAt: Date | null };
}

export type AdminAccessDecision = { ok: true } | { ok: false; denial: AdminDenial };

const deny = (denial: AdminDenial): AdminAccessDecision => ({ ok: false, denial });

/** La decisione di requireAdmin, funzione pura (nota (7) del piano). */
export function decideAdminAccess({ adminHost, session, nomination }: AdminAccessInput): AdminAccessDecision {
  if (!adminHost) return deny('not_found');
  if (!session.ok) {
    if (session.reason === 'expired') return deny('expired');
    if (session.reason === 'enrollment') return deny('passkey_required');
    return deny('not_found');
  }
  if (nomination === undefined || nomination.since === null) return deny('not_found');
  if (session.kind !== 'passkey' || session.passkeyId === null) return deny('passkey_required');
  return isCreatedAfter(nomination.passkeyCreatedAt, nomination.since) ? { ok: true } : deny('passkey_required');
}

/** Il rifiuto nei route handler: stato, codice e messaggio. Una sessione scaduta vale come assente (404). */
const DENIALS: Record<AdminDenial, { status: number; code: string; message: string }> = {
  not_found: { status: 404, code: 'NOT_FOUND', message: 'Pagina non trovata.' },
  expired: { status: 404, code: 'NOT_FOUND', message: 'Pagina non trovata.' },
  passkey_required: {
    status: 403,
    code: 'PASSKEY_REQUIRED',
    message: 'Per il pannello serve un accesso con la passkey registrata dal link di nomina.',
  },
};

/** La risposta di un route handler per il rifiuto: lo stato e { code, message }. */
export function adminDenialResponse(denial: AdminDenial): Response {
  const { status, code, message } = DENIALS[denial];
  return Response.json({ code, message }, { status });
}

/** Il rifiuto per pagine e azioni server: notFound() (404), il rimando al login del pannello, forbidden() (403). */
export function throwAdminDenial(denial: AdminDenial): never {
  if (denial === 'not_found') notFound();
  if (denial === 'expired') redirect('/accedi');
  forbidden();
}

/** Il contesto di una richiesta del pannello ammessa. */
export interface AdminCtx {
  userId: string;
}

export type AdminAccessResult = { ok: true; ctx: AdminCtx } | { ok: false; denial: AdminDenial };

/** I passi di requireAdmin sugli header dati; non lancia mai le funzioni di Next. */
export async function resolveAdminAccess(headers: Headers): Promise<AdminAccessResult> {
  if (!isAdminHost(headers.get('host'))) return { ok: false, denial: 'not_found' };
  const current = await readHostSession(headers, 'admin');
  const session: AdminAccessInput['session'] = current.ok
    ? { ok: true, userId: current.userId, kind: current.kind, passkeyId: current.passkeyId }
    : current;
  let nomination: AdminAccessInput['nomination'];
  if (current.ok) {
    const dates = await adminPasskeyDates(current.userId, current.passkeyId);
    nomination = { since: dates.platformAdminSince, passkeyCreatedAt: dates.passkeyCreatedAt };
  }
  const decision = decideAdminAccess({ adminHost: true, session, nomination });
  if (!decision.ok) return decision;
  return { ok: true, ctx: { userId: (session as { userId: string }).userId } };
}

/** Pagine e azioni server: il contesto, oppure il rifiuto lanciato con le funzioni di next/navigation. */
export async function requireAdmin(): Promise<AdminCtx>;
/** Route handler: il contesto, oppure la Response del rifiuto. */
export async function requireAdmin(request: Request): Promise<AdminCtx | Response>;
export async function requireAdmin(request?: Request): Promise<AdminCtx | Response> {
  if (request !== undefined) {
    const result = await resolveAdminAccess(request.headers);
    return result.ok ? result.ctx : adminDenialResponse(result.denial);
  }
  const result = await resolveAdminAccess(await requestHeaders());
  if (!result.ok) throwAdminDenial(result.denial);
  return result.ctx;
}
