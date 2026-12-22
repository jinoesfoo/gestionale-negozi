// Le letture del registro delle azioni (08 OPS-022, §Registro; 07 §Letture; note del piano di OPS-T08, decisioni 12 e
// 13):
// - readShopAudit(ctx, filtri, pagina): il registro del negozio per la pagina /n/<slug>/registro, in una withShop in
//   sola lettura: la RLS di audit_log mostra le sole righe del negozio del contesto (le righe a livello di utente hanno
//   shop_id NULL e restano fuori). Nome ed email si leggono solo per le righe di un utente: l'amministratore resta
//   «Amministratore». Con le righe vengono i membri del negozio e le azioni presenti nel suo registro, per i filtri;
// - readPlatformAudit(adminId, filtri, pagina): il registro di piattaforma del pannello, con admin_platform_audit dentro
//   withUser(adminId) (chi chiama ha già fatto requireAdmin()): la funzione rifiuta con 42501 chi non è un
//   amministratore attivo.
// Filtri: utente, azione e i giorni da e a (AAAA-MM-GG, giorni di Roma compresi); un giorno non valido si ignora
// (auditDay), così la lettura non fallisce. 50 righe per pagina dalla più recente: si chiede una riga in più per sapere
// se esiste una pagina dopo. Le date tornano come Date: tx.execute di Drizzle restituisce i timestamptz come testo.
import { type SQL, sql } from 'drizzle-orm';
import { type ShopCtx, withShop, withUser } from './context';

/** Le righe di una pagina del registro. */
export const AUDIT_PAGE_SIZE = 50;

/** L'offset più alto che admin_platform_audit accetta (int). */
const MAX_INT = 2_147_483_647;

/** Nel filtro utente del registro del negozio: le righe del sistema e quelle degli amministratori. */
export const AUDIT_USER_SYSTEM = 'sistema';
export const AUDIT_USER_ADMIN = 'amministratore';

/** I filtri del registro, ognuno null se assente. */
export interface AuditFilters {
  /** Negozio: l'id di un utente, oppure «sistema» o «amministratore»; piattaforma: l'id o l'email dell'utente. */
  user: string | null;
  action: string | null;
  /** Primo giorno di Roma compreso, AAAA-MM-GG. */
  from: string | null;
  /** Ultimo giorno di Roma compreso, AAAA-MM-GG. */
  to: string | null;
}

export type AuditActorType = 'user' | 'admin' | 'system';

/** Una riga del registro del negozio. */
export interface ShopAuditRow {
  id: string;
  createdAt: Date;
  actorType: AuditActorType;
  actorUserId: string | null;
  /** Nome ed email dell'utente autore: null per le righe del sistema o di un amministratore, o se non esiste più. */
  actorName: string | null;
  actorEmail: string | null;
  action: string;
  objectType: string | null;
  objectId: string | null;
  before: unknown;
  after: unknown;
  ip: string | null;
}

/** Un membro del negozio nel filtro per utente. */
export type AuditMember = {
  userId: string;
  name: string;
  email: string;
};

export interface ShopAuditPage {
  rows: ShopAuditRow[];
  hasNext: boolean;
  /** I membri del negozio (anche quelli disattivati), per nome ed email. */
  members: AuditMember[];
  /** Le azioni presenti nel registro del negozio, in ordine alfabetico. */
  actions: string[];
}

/** Una riga del registro di piattaforma (admin_platform_audit). */
export interface PlatformAuditRow {
  id: string;
  createdAt: Date;
  actorType: AuditActorType;
  actorUserId: string | null;
  /** L'email dell'utente autore; null se non esiste più o per le righe senza utente. */
  actorEmail: string | null;
  action: string;
  objectType: string | null;
  objectId: string | null;
  before: unknown;
  after: unknown;
  ip: string | null;
  userAgent: string | null;
}

export interface PlatformAuditPage {
  rows: PlatformAuditRow[];
  hasNext: boolean;
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Il giorno, se è una data vera scritta AAAA-MM-GG (anno da 100); altrimenti null. */
export function auditDay(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = DAY.exec(value);
  if (match === null) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  const valid =
    year >= 100 && date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  return valid ? value : null;
}

/** Limite e offset della pagina (da 1): una riga in più, per sapere se esiste una pagina dopo. */
function pageWindow(page: number): { limit: number; offset: number } {
  const current = Number.isSafeInteger(page) && page >= 1 ? page : 1;
  return { limit: AUDIT_PAGE_SIZE + 1, offset: (current - 1) * AUDIT_PAGE_SIZE };
}

/** Le righe da mostrare (al più 50) e se esiste una pagina dopo. */
function pageRows<T>(rows: readonly T[]): { rows: T[]; hasNext: boolean } {
  return { rows: rows.slice(0, AUDIT_PAGE_SIZE), hasNext: rows.length > AUDIT_PAGE_SIZE };
}

type Wire<T> = Omit<T, 'createdAt'> & { createdAt: Date | string };

const toDate = (value: Date | string): Date => (value instanceof Date ? value : new Date(value));

/** Le condizioni dei filtri del registro del negozio (a è la riga di audit_log). */
function shopConditions(shopId: string, filters: AuditFilters): SQL[] {
  const conditions: SQL[] = [sql`a.shop_id = ${shopId}::uuid`];
  if (filters.user === AUDIT_USER_SYSTEM) conditions.push(sql`a.actor_type = 'system'`);
  else if (filters.user === AUDIT_USER_ADMIN) conditions.push(sql`a.actor_type = 'admin'`);
  else if (filters.user !== null) conditions.push(sql`a.actor_type = 'user' AND a.actor_user_id = ${filters.user}`);
  if (filters.action !== null) conditions.push(sql`a.action = ${filters.action}`);
  const from = auditDay(filters.from);
  if (from !== null) conditions.push(sql`a.created_at >= (${from}::date::timestamp AT TIME ZONE 'Europe/Rome')`);
  const to = auditDay(filters.to);
  if (to !== null) conditions.push(sql`a.created_at < ((${to}::date + 1)::timestamp AT TIME ZONE 'Europe/Rome')`);
  return conditions;
}

/** Il registro del negozio del contesto, filtrato, alla pagina data (da 1), con i membri e le azioni per i filtri. */
export async function readShopAudit(ctx: ShopCtx, filters: AuditFilters, page: number): Promise<ShopAuditPage> {
  const { limit, offset } = pageWindow(page);
  return withShop({ ...ctx, readOnly: true }, async (tx) => {
    const found = await tx.execute<Wire<ShopAuditRow>>(sql`
      SELECT a.id::text AS "id", a.created_at AS "createdAt", a.actor_type AS "actorType",
             a.actor_user_id AS "actorUserId", u."name" AS "actorName", u."email" AS "actorEmail", a.action AS "action",
             a.object_type AS "objectType", a.object_id AS "objectId", a.before AS "before", a.after AS "after",
             host(a.ip) AS "ip"
        FROM public.audit_log AS a
        LEFT JOIN public."user" AS u ON a.actor_type = 'user' AND u."id" = a.actor_user_id
       WHERE ${sql.join(shopConditions(ctx.shopId, filters), sql` AND `)}
       ORDER BY a.created_at DESC, a.id DESC
       LIMIT ${limit} OFFSET ${offset}`);
    const members = await tx.execute<AuditMember>(sql`
      SELECT u."id" AS "userId", u."name" AS "name", u."email" AS "email"
        FROM public."user" AS u
       WHERE u."id" IN (SELECT m.user_id FROM public.memberships AS m WHERE m.shop_id = ${ctx.shopId}::uuid)
       ORDER BY u."name", u."email", u."id"`);
    const actions = await tx.execute<{ action: string }>(sql`
      SELECT DISTINCT action AS "action" FROM public.audit_log WHERE shop_id = ${ctx.shopId}::uuid ORDER BY action`);
    const rows = found.rows.map((row) => ({ ...row, createdAt: toDate(row.createdAt) }));
    return { ...pageRows(rows), members: members.rows, actions: actions.rows.map((row) => row.action) };
  });
}

/** I filtri per admin_platform_audit: solo le chiavi con un valore, e i giorni solo se validi (altrimenti 22023). */
function platformFilters(filters: AuditFilters): Record<string, string> {
  const result: Record<string, string> = {};
  if (filters.action !== null) result.action = filters.action;
  if (filters.user !== null) result.user = filters.user;
  const from = auditDay(filters.from);
  if (from !== null) result.from = from;
  const to = auditDay(filters.to);
  if (to !== null) result.to = to;
  return result;
}

/** Il registro di piattaforma (righe con shop_id NULL), filtrato, alla pagina data (da 1). */
export async function readPlatformAudit(
  adminId: string,
  filters: AuditFilters,
  page: number,
): Promise<PlatformAuditPage> {
  const { limit, offset } = pageWindow(page);
  if (offset > MAX_INT) return { rows: [], hasNext: false };
  const payload = JSON.stringify(platformFilters(filters));
  return withUser(adminId, async (tx) => {
    const found = await tx.execute<Wire<PlatformAuditRow>>(sql`
      SELECT id::text AS "id", created_at AS "createdAt", actor_type AS "actorType", actor_user_id AS "actorUserId",
             actor_email AS "actorEmail", action AS "action", object_type AS "objectType", object_id AS "objectId",
             before AS "before", after AS "after", host(ip) AS "ip", user_agent AS "userAgent"
        FROM public.admin_platform_audit(${payload}::jsonb, ${limit}::int, ${offset}::int)`);
    return pageRows(found.rows.map((row) => ({ ...row, createdAt: toDate(row.createdAt) })));
  });
}
