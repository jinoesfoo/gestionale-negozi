// Righe del registro a livello di utente (03 §Registro delle azioni a livello di utente; OPS-020; ACC-T03): si scrivono
// con la funzione di piattaforma audit_platform(...) (02), con actor_type = 'user', actor_user_id = l'utente e shop_id
// nullo, perché app_user non inserisce in audit_log righe senza negozio. Connessione dell'app (DATABASE_URL, app_user);
// gli errori escono come DbError (00 §4.2). Ogni riga è un'istruzione a sé: le scritture di Better Auth non stanno in
// una transazione del progetto (03 §Better Auth, decisione del piano di ACC-T01). Fa eccezione user_created dell'utente
// nato da invites/accept, che si scrive con auditUserTx nella transazione della membership: se l'accettazione non
// riesce, l'utente si cancella e la riga sparisce con la transazione (03, riga di ACC-T06, ripianificazione (R1)).
import { isIP } from 'node:net';
import { type SQL, sql } from 'drizzle-orm';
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

/** I valori di audit_platform dopo actor_type, nell'ordine dei suoi parametri. */
function platformValues(entry: UserAuditEntry) {
  return [
    entry.userId,
    entry.action,
    entry.objectType ?? null,
    entry.objectId ?? null,
    entry.before === undefined || entry.before === null ? null : JSON.stringify(entry.before),
    entry.after === undefined || entry.after === null ? null : JSON.stringify(entry.after),
    validIp(entry.ip),
    entry.userAgent ?? null,
  ] as const;
}

/** Scrive una riga del registro di piattaforma dell'utente. */
export async function auditUser(entry: UserAuditEntry): Promise<void> {
  try {
    await getPool().query(`SELECT public.audit_platform('user', $1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::inet, $8)`, [
      ...platformValues(entry),
    ]);
  } catch (error) {
    throw toDbError(error);
  }
}

/** La sola operazione di una transazione Drizzle che serve ad auditUserTx. */
export interface PlatformAuditTx {
  execute(query: SQL): PromiseLike<unknown>;
}

/**
 * Come auditUser, ma nella transazione ricevuta (per esempio quella di withShop: audit_platform è SECURITY DEFINER e non
 * guarda il negozio del contesto). Se la transazione si annulla, la riga sparisce con lei; gli errori li traduce chi
 * apre la transazione.
 */
export async function auditUserTx(tx: PlatformAuditTx, entry: UserAuditEntry): Promise<void> {
  const [userId, action, objectType, objectId, before, after, ip, userAgent] = platformValues(entry);
  await tx.execute(
    sql`SELECT public.audit_platform('user', ${userId}, ${action}, ${objectType}, ${objectId}, ${before}::jsonb,
                                     ${after}::jsonb, ${ip}::inet, ${userAgent})`,
  );
}
