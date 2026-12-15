// Negozi, membership, registro e sessioni forti per i test di ACC-T05 (area 03: ACC-003, ACC-010, ACC-011; area 02:
// NEG-006, NEG-007; ADM-013, OPS-020), nota (10)(d) del piano di ACC-T05. È l'aiuto unico dei negozi di prova: lo
// usano Vitest (tests/integration/app, con rolePool('owner')) e Playwright (tests/e2e, con il pool del proprietario
// delle prove), quindi riceve il Pool del proprietario come argomento, non importa vitest, @playwright/test,
// tests/fixtures/db.ts né moduli di src/, e non legge process.env. Unica eccezione, da ACC-T06 (piano (7)(d)):
// src/config/terms.ts, con un percorso relativo, perché non ha import; addShopOwner lo importa quando la si chiama, non
// in cima al file, così il file si carica anche quando terms.ts manca (fase test di ACC-T06) e fallisce solo chi crea
// un titolare. Non dipende da codice che manca: in fase test si carica già, e i file che lo usano falliscono per i
// moduli nuovi del loro compito (per ACC-T05 @/server/auth/access e gli altri).
// I file di test girano in parallelo sullo stesso database, che è anche quello di sviluppo: ogni negozio ha un
// sottodominio casuale `acc-t05-<etichetta>-<8 caratteri esadecimali>` e si cancella per id alla fine (mai negozio-a
// né negozio-b). I titolari nascono solo da addShopOwner, che scrive anche l'accettazione delle condizioni (ACC-T06).
// SQL esplicito con nomi qualificati; tabelle e colonne di Better Auth hanno i nomi fisici singolari e in camelCase,
// tra virgolette (00 §6). Gli errori sono messaggi italiani senza valori personali.
import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';

export type TestMembershipRole = 'owner' | 'manager' | 'operator' | 'accountant';

export interface TestShop {
  id: string;
  subdomain: string;
  name: string;
}

/**
 * L'etichetta del sottodominio: [a-z0-9-], da 1 a 12 caratteri; con il prefisso e il suffisso il sottodominio resta
 * nei 40 caratteri di NEG-001 e finisce con una cifra o una lettera.
 */
const LABEL = /^[a-z0-9-]{1,12}$/;

/**
 * Un negozio di prova scritto dal proprietario, in prova (`trial`, il predefinito della tabella) oppure `closed`, con
 * `closed_at` e `status_changed_at` all'ora attuale. Nome predefinito `Negozio <etichetta>`.
 */
export async function createTestShop(
  owner: Pool,
  label: string,
  options: { name?: string; status?: 'trial' | 'closed' } = {},
): Promise<TestShop> {
  if (!LABEL.test(label)) {
    throw new Error("L'etichetta del negozio di prova deve avere da 1 a 12 caratteri fra a-z, 0-9 e «-».");
  }
  const subdomain = `acc-t05-${label}-${randomBytes(4).toString('hex')}`;
  const name = options.name ?? `Negozio ${label}`;
  const result =
    options.status === 'closed'
      ? await owner.query<{ id: string }>(
          `INSERT INTO public.shops (name, subdomain, status, closed_at, status_changed_at)
           VALUES ($1, $2, 'closed', now(), now()) RETURNING id::text AS id`,
          [name, subdomain],
        )
      : await owner.query<{ id: string }>(
          `INSERT INTO public.shops (name, subdomain, status) VALUES ($1, $2, 'trial') RETURNING id::text AS id`,
          [name, subdomain],
        );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error('Il negozio di prova non è stato creato.');
  return { id, subdomain, name };
}

/**
 * Cambia lo stato del negozio: `closed` imposta `closed_at` e `status_changed_at` all'ora attuale; `trial` toglie
 * `closed_at` e imposta `status_changed_at` all'ora attuale.
 */
export async function setShopStatus(owner: Pool, shopId: string, status: 'trial' | 'closed'): Promise<void> {
  const result =
    status === 'closed'
      ? await owner.query(
          `UPDATE public.shops SET status = 'closed', closed_at = now(), status_changed_at = now() WHERE id = $1::uuid`,
          [shopId],
        )
      : await owner.query(
          `UPDATE public.shops SET status = 'trial', closed_at = NULL, status_changed_at = now() WHERE id = $1::uuid`,
          [shopId],
        );
  if (result.rowCount !== 1) throw new Error('Negozio di prova non trovato: lo stato non è cambiato.');
}

/**
 * Una membership dell'utente nel negozio, attiva salvo `active: false`, con qualsiasi ruolo della tabella (anche
 * `operator`, che in fase 0 vale come nessuna membership). Restituisce l'id della membership. I titolari si creano con
 * addShopOwner.
 */
export async function addShopMember(
  owner: Pool,
  shopId: string,
  userId: string,
  role: TestMembershipRole,
  options: { active?: boolean } = {},
): Promise<string> {
  const result = await owner.query<{ id: string }>(
    `INSERT INTO public.memberships (shop_id, user_id, role, active) VALUES ($1::uuid, $2, $3, $4)
     RETURNING id::text AS id`,
    [shopId, userId, role, options.active ?? true],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error('La membership di prova non è stata creata.');
  return id;
}

/**
 * Un titolare attivo del negozio; restituisce l'id della membership. È l'unico punto che crea i titolari dei test, e
 * scrive anche la sua accettazione della versione corrente delle condizioni con tutte le clausole (08 OPS-048; ACC-T06,
 * piano (7)(d)), come fa invites/accept: così i titolari dei test esistenti restano validi quando il negozio richiede
 * le condizioni accettate. `id` e `accepted_at` li riempiono i DEFAULT; `ip` resta NULL.
 */
export async function addShopOwner(owner: Pool, shopId: string, userId: string): Promise<string> {
  const membershipId = await addShopMember(owner, shopId, userId, 'owner');
  const { TERMS } = await import('../../src/config/terms');
  await owner.query(
    `INSERT INTO public.terms_acceptances (shop_id, user_id, version, clauses) VALUES ($1::uuid, $2, $3, $4::jsonb)`,
    [shopId, userId, TERMS.version, JSON.stringify(TERMS.clauses.map((clause) => clause.id))],
  );
  return membershipId;
}

/**
 * Cambia ruolo o stato di una membership con il proprietario, senza passare dalle azioni (per esempio a metà prova).
 */
export async function setMembership(
  owner: Pool,
  membershipId: string,
  change: { role?: TestMembershipRole; active?: boolean },
): Promise<void> {
  const sets: string[] = [];
  const values: unknown[] = [membershipId];
  if (change.role !== undefined) {
    values.push(change.role);
    sets.push(`role = $${values.length}`);
  }
  if (change.active !== undefined) {
    values.push(change.active);
    sets.push(`active = $${values.length}`);
  }
  if (sets.length === 0) return;
  const result = await owner.query(`UPDATE public.memberships SET ${sets.join(', ')} WHERE id = $1::uuid`, values);
  if (result.rowCount !== 1) throw new Error('Membership di prova non trovata: non è cambiata.');
}

/** Ruolo e stato della membership, o undefined se non c'è. */
export async function membershipOf(
  owner: Pool,
  membershipId: string,
): Promise<{ role: string; active: boolean } | undefined> {
  const result = await owner.query<{ role: string; active: boolean }>(
    'SELECT role, active FROM public.memberships WHERE id = $1::uuid',
    [membershipId],
  );
  return result.rows[0];
}

/**
 * Cancella i negozi dati per id. Le membership, le righe di audit_log del negozio e i segreti del negozio seguono in
 * cascata (chiavi esterne verso shops con ON DELETE CASCADE: drizzle/0009_auth.sql, 0004_shops.sql e
 * 0007_shop_secrets.sql). Gli utenti si cancellano dopo, con deleteTestUsers.
 *
 * Da BIL-T11 (05, note del piano, decisione 14; 02 NEG-T05, nota (13)(b)): un negozio con righe di sdi_invoices non si
 * cancella con DELETE, perché il trigger append_only_guard di R-DATI-9 rifiuta la cancellazione delle righe anche al
 * proprietario e anche in cascata. Quei negozi si segnano is_test con purge_requested_at e si cancellano con
 * purgeTestShops (purge_shop, l'unica eccezione dichiarata di R-DATI-9); gli altri come prima, con DELETE. Prima che
 * la tabella esista (to_regclass nullo) nessun negozio ha righe.
 */
export async function deleteTestShops(owner: Pool, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const table = await owner.query<{ present: boolean }>(
    "SELECT to_regclass('public.sdi_invoices') IS NOT NULL AS present",
  );
  if (table.rows[0]?.present === true) {
    const withInvoices = await owner.query<{ id: string }>(
      'SELECT DISTINCT shop_id::text AS id FROM public.sdi_invoices WHERE shop_id = ANY($1::uuid[])',
      [ids],
    );
    await purgeTestShops(
      owner,
      withInvoices.rows.map((row) => row.id),
    );
  }
  await owner.query('DELETE FROM public.shops WHERE id = ANY($1::uuid[])', [ids]);
}

/**
 * Cancella i negozi dati con purge_shop, come isolation-check (BIL-T09): li segna is_test con purge_requested_at (se
 * non ce l'hanno già), chiama purge_shop per ciascuno (il proprietario è anche il proprietario della funzione) e
 * toglie le righe di piattaforma shop_purged che la funzione scrive. purge_shop cancella anche i membri rimasti senza
 * altre membership: deleteTestUsers, dopo, non li trova più. Un id che non è più un negozio si salta.
 */
export async function purgeTestShops(owner: Pool, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const marked = await owner.query<{ id: string }>(
    `UPDATE public.shops SET is_test = true, purge_requested_at = coalesce(purge_requested_at, now())
      WHERE id = ANY($1::uuid[]) RETURNING id::text AS id`,
    [ids],
  );
  for (const { id } of marked.rows) await owner.query('SELECT public.purge_shop($1::uuid)', [id]);
  await owner.query(
    "DELETE FROM public.audit_log WHERE shop_id IS NULL AND action = 'shop_purged' AND object_id = ANY($1::text[])",
    [ids],
  );
}

/** `shops.last_activity_at` del negozio (NEG-006, ADM-013), o null se non è mai stata scritta. */
export async function lastActivityOf(owner: Pool, shopId: string): Promise<Date | null> {
  const result = await owner.query<{ last_activity_at: Date | null }>(
    'SELECT last_activity_at FROM public.shops WHERE id = $1::uuid',
    [shopId],
  );
  const row = result.rows[0];
  if (row === undefined) throw new Error('Negozio di prova non trovato: manca la sua ultima attività.');
  return row.last_activity_at;
}

/** Imposta `shops.last_activity_at` a now() meno questi secondi, oppure a null. */
export async function setLastActivity(owner: Pool, shopId: string, secondsAgo: number | null): Promise<void> {
  const result =
    secondsAgo === null
      ? await owner.query('UPDATE public.shops SET last_activity_at = NULL WHERE id = $1::uuid', [shopId])
      : await owner.query(
          `UPDATE public.shops SET last_activity_at = now() - make_interval(secs => $2::double precision)
            WHERE id = $1::uuid`,
          [shopId, secondsAgo],
        );
  if (result.rowCount !== 1) throw new Error("Negozio di prova non trovato: l'ultima attività non è cambiata.");
}

export interface ShopAuditRow {
  action: string;
  actor_type: string;
  actor_user_id: string | null;
  object_type: string | null;
  object_id: string | null;
  before: unknown;
  after: unknown;
  /** host(ip): l'indirizzo senza la lunghezza della maschera, o null. */
  ip: string | null;
  user_agent: string | null;
}

/** Le righe di audit_log del negozio, in ordine di created_at e id, eventualmente solo per le azioni date. */
export async function shopAudit(owner: Pool, shopId: string, actions?: readonly string[]): Promise<ShopAuditRow[]> {
  const result = await owner.query<ShopAuditRow>(
    `SELECT action, actor_type, actor_user_id, object_type, object_id, before, after, host(ip) AS ip, user_agent
       FROM public.audit_log
      WHERE shop_id = $1::uuid AND ($2::text[] IS NULL OR action = ANY($2::text[]))
      ORDER BY created_at, id`,
    [shopId, actions ?? null],
  );
  return result.rows;
}

/**
 * Il token della sessione dal valore del cookie firmato __Host-ba.session_token (`<token>.<firma>`, codificato per
 * l'URL), come lo danno i cookie del browser negli e2e.
 */
export function sessionTokenFromCookieValue(value: string): string {
  return decodeURIComponent(value).split('.')[0]!;
}

/**
 * Rende forte la sessione del token (03 ACC-003, ACC-011): `kind` `password_totp` (il predefinito) o `passkey`, e
 * `authenticatedAt` uguale a now() meno `authenticatedSecondsAgo` secondi (predefinito 0: un accesso forte recente).
 * Serve agli e2e, dove la cerimonia del secondo fattore non è l'oggetto della prova.
 */
export async function strengthenSession(
  owner: Pool,
  token: string,
  kind: 'passkey' | 'password_totp' = 'password_totp',
  options: { authenticatedSecondsAgo?: number } = {},
): Promise<void> {
  const result = await owner.query(
    `UPDATE public."session"
        SET "kind" = $2, "authenticatedAt" = now() - make_interval(secs => $3::double precision)
      WHERE "token" = $1`,
    [token, kind, options.authenticatedSecondsAgo ?? 0],
  );
  if (result.rowCount !== 1) throw new Error('Sessione di prova non trovata: non è stata resa forte.');
}
