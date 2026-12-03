// Righe del registro a livello di utente (03 §Registro delle azioni a livello di utente; OPS-020; ACC-T03): si scrivono
// con la funzione di piattaforma audit_platform(...) (02), con actor_type = 'user', actor_user_id = l'utente e shop_id
// nullo, perché app_user non inserisce in audit_log righe senza negozio. Connessione dell'app (DATABASE_URL, app_user);
// gli errori escono come DbError (00 §4.2). Ogni riga è un'istruzione a sé: le scritture di Better Auth non stanno in
// una transazione del progetto (03 §Better Auth, decisione del piano di ACC-T01).
import { isIP } from 'node:net';
import { getPool } from './client';
import { toDbError } from './errors';

export interface UserAuditEntry {
  /** L'utente autore dell'azione. */
  userId: string;
  action: string;
  objectType?: string | null;
  objectId?: string | null;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  /** L'indirizzo del client, se noto (deve essere un IP valido, altrimenti si scrive nullo). */
  ip?: string | null;
  userAgent?: string | null;
}

/**
 * L'indirizzo, se è un IPv4 o un IPv6 valido; altrimenti null. La colonna è inet: un valore non valido farebbe fallire
 * la scrittura della riga, e con essa la richiesta (per esempio un X-Forwarded-For arrivato senza passare da Caddy).
 * Lo usa anche l'istruzione dei browser nuovi di auth-counters.ts (03 ACC-005).
 */
export function validIp(ip: string | null | undefined): string | null {
  const value = ip?.trim();
  if (value === undefined || value === '') return null;
  return isIP(value) !== 0 ? value : null;
}

/** Scrive una riga del registro di piattaforma dell'utente. */
export async function auditUser(entry: UserAuditEntry): Promise<void> {
  try {
    await getPool().query(`SELECT public.audit_platform('user', $1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::inet, $8)`, [
      entry.userId,
      entry.action,
      entry.objectType ?? null,
      entry.objectId ?? null,
      entry.before === undefined || entry.before === null ? null : JSON.stringify(entry.before),
      entry.after === undefined || entry.after === null ? null : JSON.stringify(entry.after),
      validIp(entry.ip),
      entry.userAgent ?? null,
    ]);
  } catch (error) {
    throw toDbError(error);
  }
}
