import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { Client, type PoolClient } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { closeDb } from '@/server/db/client';
import { withShop } from '@/server/db/context';
import { closeRolePools, rolePool, testDatabaseUrl } from '../../fixtures/db';
import { createTestShop, deleteTestShops, setShopStatus, shopAudit, type TestShop } from '../../fixtures/shops';

// La tabella invitations e le funzioni di piattaforma invitation_lookup(text) e invitation_claim(text) (03 ACC-020,
// §Plugin `invites`, r. 171-177; 02 §Funzioni di piattaforma e NEG-006; 00 §4.3; 08 OPS-020), ACC-T06, piano (7)(b)
// e punti (2)(a), (2)(b) e (8)(c), sul modello di shop-functions.test.ts:
// - tabella: le colonne del piano (nessuna con il token in chiaro: solo token_hash, SHA-256 esadecimale), id uuidv7,
//   email in minuscolo e ruolo fra owner, manager e accountant (CHECK), token_hash unico, la sola chiave esterna verso
//   shops con ON DELETE CASCADE (invited_by senza chiave esterna), RLS abilitata e forzata con la policy standard;
// - catalogo: SECURITY DEFINER di app_owner, LANGUAGE sql, search_path = public, pg_temp, STABLE invitation_lookup e
//   VOLATILE invitation_claim, il tipo restituito di 02 e come unico destinatario EXECUTE app_user; app_worker riceve
//   42501 sulla funzione, app_jobs 42501 già sullo schema public;
// - invitation_lookup: la riga (invitation_id, shop_id, shop_name, subdomain, email, role) di un invito valido
//   (accepted_at nullo, expires_at futura, negozio non closed), cercato per hash e mai per token; nessun effetto, e
//   claimed_at non conta; nessuna riga per un invito scaduto, accettato, di un negozio closed, o dentro una withShop;
// - invitation_claim: la riga (invitation_id, shop_id, subdomain, email, role) e claimed_at = now() una volta sola;
//   nessuna riga per un invito già riservato da meno di 10 minuti, scaduto, accettato, di un negozio closed,
//   sconosciuto, o dentro una withShop; una riserva di più di 10 minuti fa si riprende; scrittura di servizio senza
//   righe di audit_log (OPS-020); 20 chiamate simultanee da 20 connessioni di app_user danno una sola riga, con la
//   riga dell'invito bloccata dal proprietario finché tutte aspettano (prova deterministica, come le prove di ACC-011 in
//   shop-members.test.ts).
// Gli inviti li scrive il proprietario con l'hash di un token casuale di 32 byte in base64url (la forma del plugin);
// il tempo si sposta retrodatando expires_at e claimed_at con il proprietario (00 §5), mai con orologi finti. I negozi
// hanno sottodominio casuale (tests/fixtures/shops.ts) e si cancellano per id alla fine; gli inviti li seguono in
// cascata. In fase test la tabella e le funzioni non esistono ancora (nascono con le migrazioni 0018 e 0019 in fase
// codice): le prove falliscono perché mancano (nessuna riga nel catalogo, 42P01 e 42883).

const INVITATION_LOOKUP = 'public.invitation_lookup(text)';
const INVITATION_CLAIM = 'public.invitation_claim(text)';
const DAY_SECONDS = 86_400;
const MINUTE_SECONDS = 60;
/** Le chiamate simultanee di invitation_claim, ciascuna con la sua connessione di app_user. */
const CLAIMERS = 20;
/** Il tempo massimo per vedere le chiamate in attesa dietro il blocco del proprietario, e l'intervallo dei controlli. */
const WAIT_TIMEOUT_MS = 15_000;
const WAIT_POLL_MS = 50;

const owner = () => rolePool('owner');
const createdShops: string[] = [];

afterAll(async () => {
  // Gli inviti seguono la cancellazione dei negozi (ON DELETE CASCADE verso shops).
  await deleteTestShops(owner(), createdShops);
  await closeDb();
  await closeRolePools();
});

async function newShop(label: string, options: { name?: string; status?: 'trial' | 'closed' } = {}): Promise<TestShop> {
  const shop = await createTestShop(owner(), label, options);
  createdShops.push(shop.id);
  return shop;
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
/** Un token come quello del plugin invites: 32 byte casuali in base64url (00 §4.3). */
const newToken = () => randomBytes(32).toString('base64url');

type InvitationRole = 'owner' | 'manager' | 'accountant';

interface InvitationSetup {
  role?: InvitationRole;
  email?: string;
  /** expires_at = now() più questi secondi (negativi: già scaduto); predefinito 7 giorni. */
  expiresInSeconds?: number;
  /** claimed_at = now() meno questi secondi; senza, NULL. */
  claimedSecondsAgo?: number;
  /** accepted_at = now(); senza, NULL. */
  accepted?: boolean;
}

interface TestInvitation {
  id: string;
  shop: TestShop;
  email: string;
  role: InvitationRole;
  /** Il token del link: non sta nel database. */
  token: string;
  /** SHA-256 esadecimale del token, cioè token_hash. */
  hash: string;
}

/** Un invito scritto dal proprietario con l'hash di un token casuale; restituisce anche il token. */
async function insertInvitation(shop: TestShop, setup: InvitationSetup = {}): Promise<TestInvitation> {
  const token = newToken();
  const hash = sha256(token);
  const email = setup.email ?? `invitato-${randomUUID().slice(0, 8)}@prove.invalid`;
  const role = setup.role ?? 'manager';
  const result = await owner().query<{ id: string }>(
    `INSERT INTO public.invitations (shop_id, email, role, token_hash, invited_by, expires_at, claimed_at, accepted_at)
     VALUES ($1::uuid, $2, $3, $4, $5, now() + make_interval(secs => $6::double precision),
             CASE WHEN $7::double precision IS NULL THEN NULL
                  ELSE now() - make_interval(secs => $7::double precision) END,
             CASE WHEN $8::boolean THEN now() END)
     RETURNING id::text AS id`,
    [
      shop.id,
      email,
      role,
      hash,
      `prova-invitante-${randomUUID().slice(0, 8)}`,
      setup.expiresInSeconds ?? 7 * DAY_SECONDS,
      setup.claimedSecondsAgo ?? null,
      setup.accepted ?? false,
    ],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) throw new Error("L'invito di prova non è stato creato.");
  return { id, shop, email, role, token, hash };
}

/** claimed_at dell'invito, letto dal proprietario. */
async function claimedAtOf(invitationId: string): Promise<Date | null> {
  const result = await owner().query<{ claimed_at: Date | null }>(
    'SELECT claimed_at FROM public.invitations WHERE id = $1::uuid',
    [invitationId],
  );
  expect(result.rows, 'invito da leggere').toHaveLength(1);
  return result.rows[0]!.claimed_at;
}

/** Imposta claimed_at = now() meno questi secondi (00 §5). */
async function backdateClaim(invitationId: string, secondsAgo: number): Promise<void> {
  const result = await owner().query(
    `UPDATE public.invitations SET claimed_at = now() - make_interval(secs => $2::double precision)
      WHERE id = $1::uuid`,
    [invitationId, secondsAgo],
  );
  expect(result.rowCount, 'invito da retrodatare').toBe(1);
}

/** L'ora del database: una transazione aperta dopo questa lettura ha now() uguale o successivo. */
async function databaseNow(): Promise<Date> {
  return (await owner().query<{ now: Date }>('SELECT now() AS now')).rows[0]!.now;
}

/** Una riga di invitation_lookup. */
type LookupRow = {
  invitation_id: string;
  shop_id: string;
  shop_name: string;
  subdomain: string;
  email: string;
  role: string;
};

/** Una riga di invitation_claim. */
type ClaimRow = { invitation_id: string; shop_id: string; subdomain: string; email: string; role: string };

const lookupRow = (invitation: TestInvitation): LookupRow => ({
  invitation_id: invitation.id,
  shop_id: invitation.shop.id,
  shop_name: invitation.shop.name,
  subdomain: invitation.shop.subdomain,
  email: invitation.email,
  role: invitation.role,
});

const claimRow = (invitation: TestInvitation): ClaimRow => ({
  invitation_id: invitation.id,
  shop_id: invitation.shop.id,
  subdomain: invitation.shop.subdomain,
  email: invitation.email,
  role: invitation.role,
});

/** invitation_lookup(hash) da app_user senza contesto di negozio, come la chiama la pagina di invito. */
async function lookup(hash: string): Promise<LookupRow[]> {
  return (await rolePool('app').query<LookupRow>('SELECT * FROM public.invitation_lookup($1)', [hash])).rows;
}

/** invitation_claim(hash) da app_user senza contesto di negozio, come la chiama invites/accept. */
async function claim(hash: string): Promise<ClaimRow[]> {
  return (await rolePool('app').query<ClaimRow>('SELECT * FROM public.invitation_claim($1)', [hash])).rows;
}

async function errorOf(promise: Promise<unknown>): Promise<{ code?: string; message: string }> {
  try {
    await promise;
  } catch (error) {
    const { code, message } = error as { code?: string; message: string };
    return { code, message };
  }
  throw new Error('la promessa doveva fallire');
}

/** Proprietà della funzione in pg_proc e destinatari espliciti di EXECUTE (esclusi il proprietario e i superuser). */
async function catalogOf(signature: string): Promise<{ rows: unknown[]; grants: string[] }> {
  const fn = await owner().query(
    `SELECT prosecdef AS definer, pg_get_userbyid(proowner) AS owner, proconfig AS config, provolatile AS volatility,
            (SELECT l.lanname FROM pg_language l WHERE l.oid = prolang)::text AS language,
            pg_get_function_result(oid) AS result, proacl IS NOT NULL AS has_acl
       FROM pg_proc WHERE oid = to_regprocedure($1)`,
    [signature],
  );
  const grants = await owner().query<{ entry: string }>(
    `SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee)::text END || ' ' ||
            a.privilege_type || CASE WHEN a.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END AS entry
       FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
       LEFT JOIN pg_roles r ON r.oid = a.grantee
      WHERE p.oid = to_regprocedure($1) AND a.grantee <> p.proowner AND NOT coalesce(r.rolsuper, false)`,
    [signature],
  );
  return { rows: fn.rows, grants: grants.rows.map((row) => row.entry) };
}

/**
 * I processi in attesa dietro il pid dato: quelli con un lock di riga non concesso (l'attesa della transazione che
 * tiene la riga, transactionid, o del lock della tupla, tuple) bloccato da lui e, a catena, quelli bloccati da loro
 * (dal secondo in poi aspettano il lock di tupla del primo, non il pid del proprietario).
 */
const WAITERS_SQL = `
  WITH RECURSIVE w(pid) AS (
    SELECT pid FROM pg_locks
    WHERE NOT granted AND locktype IN ('transactionid', 'tuple') AND $1 = ANY(pg_blocking_pids(pid))
    UNION
    SELECT l.pid FROM pg_locks l JOIN w ON w.pid = ANY(pg_blocking_pids(l.pid))
    WHERE NOT l.granted AND l.locktype IN ('transactionid', 'tuple')
  )
  SELECT count(DISTINCT pid)::int AS n FROM w`;

/**
 * Aspetta, con un tempo massimo, che dietro il pid dato siano in attesa esattamente `expected` processi: vero quando
 * succede, falso se prima sono finite tutte le chiamate (`finished`), per esempio con un errore.
 */
async function waitForWaiters(pid: number, expected: number, finished: () => boolean): Promise<boolean> {
  const deadline = Date.now() + WAIT_TIMEOUT_MS;
  for (;;) {
    const result = await owner().query<{ n: number }>(WAITERS_SQL, [pid]);
    const seen = result.rows[0]!.n;
    if (seen === expected) return true;
    if (finished()) return false;
    if (Date.now() > deadline) {
      throw new Error(
        `Dopo ${WAIT_TIMEOUT_MS} ms dietro il blocco del proprietario sono in attesa ${seen} chiamate di ` +
          `invitation_claim, non ${expected}: la riserva non aspetta la riga dell'invito (ACC-020).`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, WAIT_POLL_MS));
  }
}

type ClaimOutcome = { ok: true; rows: ClaimRow[] } | { ok: false; error: unknown };

describe('invitations: tabella', () => {
  it('ACC-020 00§4.3: invitations ha le colonne del piano di ACC-T06, senza una colonna con il token in chiaro', async () => {
    const result = await owner().query<{ column_name: string; data_type: string; is_nullable: string }>(
      `SELECT column_name, data_type, is_nullable FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'invitations' ORDER BY column_name`,
    );
    const tz = 'timestamp with time zone';
    expect(result.rows.map((row) => [row.column_name, row.data_type, row.is_nullable])).toEqual([
      ['accepted_at', tz, 'YES'],
      ['claimed_at', tz, 'YES'],
      ['created_at', tz, 'NO'],
      ['email', 'text', 'NO'],
      ['expires_at', tz, 'NO'],
      ['id', 'uuid', 'NO'],
      ['invited_by', 'text', 'NO'],
      ['role', 'text', 'NO'],
      ['shop_id', 'uuid', 'NO'],
      ['token_hash', 'text', 'NO'],
    ]);
  });

  it('ACC-020: invitations ha RLS abilitata e forzata con la policy standard shop_isolation, e la sola chiave esterna verso shops con ON DELETE CASCADE (invited_by non ne ha)', async () => {
    const flags = await owner().query(
      "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'public.invitations'::regclass",
    );
    expect(flags.rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
    const policies = await owner().query<{ policyname: string; cmd: string; qual: string; with_check: string }>(
      `SELECT policyname, cmd, qual, with_check FROM pg_policies
        WHERE schemaname = 'public' AND tablename = 'invitations'`,
    );
    expect(policies.rows.map((row) => [row.policyname, row.cmd])).toEqual([['shop_isolation', 'ALL']]);
    expect(policies.rows[0]?.qual).toMatch(/\bshop_id = app_shop_id\(\)/);
    expect(policies.rows[0]?.with_check).toMatch(/\bshop_id = app_shop_id\(\)/);
    const foreignKeys = await owner().query<{ columns: string[]; referenced: string; on_delete: string }>(
      `SELECT ARRAY(SELECT a.attname::text FROM unnest(c.conkey) AS k(n)
                      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.n) AS columns,
              c.confrelid::regclass::text AS referenced, c.confdeltype::text AS on_delete
         FROM pg_constraint c WHERE c.conrelid = 'public.invitations'::regclass AND c.contype = 'f'`,
    );
    expect(foreignKeys.rows).toEqual([{ columns: ['shop_id'], referenced: 'shops', on_delete: 'c' }]);
  });

  it('ACC-020: un invito nuovo ha id uuidv7 e created_at = now(); email in maiuscolo, ruolo operator, token_hash ripetuto e negozio inesistente sono rifiutati; cancellare il negozio cancella i suoi inviti', async () => {
    const shop = await newShop('tabella');
    const before = await databaseNow();
    const invitation = await insertInvitation(shop);
    const row = await owner().query<{ version: number; created_at: Date }>(
      'SELECT uuid_extract_version(id) AS version, created_at FROM public.invitations WHERE id = $1::uuid',
      [invitation.id],
    );
    expect(row.rows[0]?.version, 'id uuidv7').toBe(7);
    expect(row.rows[0]!.created_at.getTime(), 'created_at').toBeGreaterThanOrEqual(before.getTime());

    const insertCode = async (values: { email?: string; role?: string; hash?: string; shopId?: string }) => {
      const failure = await errorOf(
        owner().query(
          `INSERT INTO public.invitations (shop_id, email, role, token_hash, invited_by, expires_at)
           VALUES ($1::uuid, $2, $3, $4, 'prova-invitante', now() + interval '7 days')`,
          [
            values.shopId ?? shop.id,
            values.email ?? `invitato-${randomUUID().slice(0, 8)}@prove.invalid`,
            values.role ?? 'manager',
            values.hash ?? sha256(newToken()),
          ],
        ),
      );
      return failure.code;
    };
    expect(await insertCode({ email: 'Invitato-Maiuscolo@Prove.Invalid' }), 'email in maiuscolo').toBe('23514');
    expect(await insertCode({ role: 'operator' }), 'ruolo operator').toBe('23514');
    expect(await insertCode({ role: 'admin' }), 'ruolo sconosciuto').toBe('23514');
    expect(await insertCode({ hash: invitation.hash }), 'token_hash ripetuto').toBe('23505');
    expect(await insertCode({ shopId: randomUUID() }), 'negozio inesistente').toBe('23503');

    await deleteTestShops(owner(), [shop.id]);
    const left = await owner().query('SELECT id FROM public.invitations WHERE id = $1::uuid', [invitation.id]);
    expect(left.rows, 'l’invito segue il negozio').toEqual([]);
  });
});

describe('invitation_lookup e invitation_claim nel catalogo', () => {
  it('ACC-020 NEG-006: invitation_lookup è SECURITY DEFINER di app_owner, LANGUAGE sql, STABLE, con search_path fisso, restituisce TABLE(invitation_id, shop_id, shop_name, subdomain, email, role) ed è eseguibile solo da app_user', async () => {
    expect(await catalogOf(INVITATION_LOOKUP)).toEqual({
      rows: [
        {
          definer: true,
          owner: 'app_owner',
          config: ['search_path=public, pg_temp'],
          volatility: 's',
          language: 'sql',
          result: 'TABLE(invitation_id uuid, shop_id uuid, shop_name text, subdomain text, email text, role text)',
          has_acl: true,
        },
      ],
      grants: ['app_user EXECUTE'],
    });
  });

  it('ACC-020 NEG-006: invitation_claim è SECURITY DEFINER di app_owner, LANGUAGE sql, VOLATILE, con search_path fisso, restituisce TABLE(invitation_id, shop_id, subdomain, email, role) ed è eseguibile solo da app_user', async () => {
    expect(await catalogOf(INVITATION_CLAIM)).toEqual({
      rows: [
        {
          definer: true,
          owner: 'app_owner',
          config: ['search_path=public, pg_temp'],
          volatility: 'v',
          language: 'sql',
          result: 'TABLE(invitation_id uuid, shop_id uuid, subdomain text, email text, role text)',
          has_acl: true,
        },
      ],
      grants: ['app_user EXECUTE'],
    });
  });

  it('ACC-020 NEG-006: app_worker e app_jobs non possono eseguire invitation_lookup e invitation_claim', async () => {
    const hash = sha256(newToken());
    const calls = [
      { name: 'invitation_lookup', text: 'SELECT * FROM public.invitation_lookup($1)' },
      { name: 'invitation_claim', text: 'SELECT * FROM public.invitation_claim($1)' },
    ];
    for (const { name, text } of calls) {
      // app_worker ha USAGE sullo schema public: lo ferma il permesso EXECUTE della funzione.
      const worker = await errorOf(rolePool('worker').query(text, [hash]));
      expect(worker, `${name} da app_worker`).toMatchObject({ code: '42501' });
      expect(worker.message, `${name} da app_worker`).toMatch(new RegExp(`^permission denied for function ${name}`));
      // app_jobs non ha USAGE sullo schema public (FON-003): PostgreSQL lo ferma già sullo schema.
      const jobs = await errorOf(rolePool('jobs').query(text, [hash]));
      expect(jobs, `${name} da app_jobs`).toMatchObject({ code: '42501' });
      expect(jobs.message, `${name} da app_jobs`).toMatch(/^permission denied for schema public/);
    }
    // Il permesso sulle funzioni dal catalogo, per i tre ruoli di runtime (anche i permessi ereditati), in ordine di
    // byte (COLLATE "C").
    const execute = await owner().query<{ fn: string; role: string; allowed: boolean }>(
      `SELECT f AS fn, r AS role, has_function_privilege(r, f, 'EXECUTE') AS allowed
         FROM unnest($1::text[]) AS f CROSS JOIN unnest(ARRAY['app_user', 'app_worker', 'app_jobs']) AS r
        ORDER BY f COLLATE "C", r COLLATE "C"`,
      [[INVITATION_CLAIM, INVITATION_LOOKUP]],
    );
    expect(execute.rows).toEqual([
      { fn: INVITATION_CLAIM, role: 'app_jobs', allowed: false },
      { fn: INVITATION_CLAIM, role: 'app_user', allowed: true },
      { fn: INVITATION_CLAIM, role: 'app_worker', allowed: false },
      { fn: INVITATION_LOOKUP, role: 'app_jobs', allowed: false },
      { fn: INVITATION_LOOKUP, role: 'app_user', allowed: true },
      { fn: INVITATION_LOOKUP, role: 'app_worker', allowed: false },
    ]);
  });
});

describe('invitation_lookup', () => {
  it('ACC-020: restituisce (invitation_id, shop_id, shop_name, subdomain, email, role) di un invito valido, per ogni ruolo, cercato per hash', async () => {
    const shop = await newShop('lookup', { name: 'Ferramenta Invito' });
    for (const role of ['owner', 'manager', 'accountant'] as const) {
      const invitation = await insertInvitation(shop, { role });
      expect(await lookup(invitation.hash), role).toEqual([lookupRow(invitation)]);
    }
  });

  it('ACC-020 00§4.3: si cerca solo per hash: il token in chiaro e un hash sconosciuto non trovano nulla', async () => {
    const shop = await newShop('lookup-hash');
    const invitation = await insertInvitation(shop);
    expect(await lookup(invitation.token), 'token in chiaro').toEqual([]);
    expect(await lookup(sha256(newToken())), 'hash sconosciuto').toEqual([]);
    // Preparativi: l'hash vero lo trova.
    expect(await lookup(invitation.hash)).toEqual([lookupRow(invitation)]);
  });

  it('ACC-020: non restituisce righe per un invito scaduto (expires_at un secondo fa) né per uno accettato', async () => {
    const shop = await newShop('lookup-usati');
    const expired = await insertInvitation(shop, { expiresInSeconds: -1 });
    const accepted = await insertInvitation(shop, { accepted: true });
    const valid = await insertInvitation(shop, { expiresInSeconds: MINUTE_SECONDS });
    expect(await lookup(expired.hash), 'scaduto').toEqual([]);
    expect(await lookup(accepted.hash), 'accettato').toEqual([]);
    expect(await lookup(valid.hash), 'valido ancora per un minuto').toEqual([lookupRow(valid)]);
  });

  it('ACC-020: l’invito di un negozio closed non è valido, e torna valido se il negozio riapre (piano (8)(c))', async () => {
    const shop = await newShop('lk-chiuso');
    const invitation = await insertInvitation(shop);
    expect(await lookup(invitation.hash), 'negozio in prova').toEqual([lookupRow(invitation)]);
    await setShopStatus(owner(), shop.id, 'closed');
    expect(await lookup(invitation.hash), 'negozio closed').toEqual([]);
    await setShopStatus(owner(), shop.id, 'trial');
    expect(await lookup(invitation.hash), 'negozio riaperto').toEqual([lookupRow(invitation)]);
    // Un negozio nato closed: l'invito non vale da subito.
    const closed = await newShop('lookup-nato', { status: 'closed' });
    expect(await lookup((await insertInvitation(closed)).hash), 'negozio nato closed').toEqual([]);
  });

  it('ACC-020: non ha effetti (claimed_at resta nullo) e non guarda claimed_at: un invito in fase di accettazione si vede ancora', async () => {
    const shop = await newShop('lk-effetti');
    const free = await insertInvitation(shop);
    await lookup(free.hash);
    await lookup(free.hash);
    expect(await claimedAtOf(free.id), 'dopo due lookup').toBeNull();
    const claimed = await insertInvitation(shop, { claimedSecondsAgo: 30 });
    expect(await lookup(claimed.hash), 'riservato 30 secondi fa').toEqual([lookupRow(claimed)]);
  });

  it('ACC-020: dentro una withShop, con il contesto di un negozio (anche quello dell’invito), non restituisce righe', async () => {
    const shop = await newShop('lookup-ctx');
    const other = await newShop('lookup-ctx-b');
    const invitation = await insertInvitation(shop);
    for (const context of [shop, other]) {
      const rows = await withShop(
        { shopId: context.id, userId: 'prova-contesto', actor: 'user' },
        async (tx) =>
          (await tx.execute<LookupRow>(sql`SELECT * FROM public.invitation_lookup(${invitation.hash})`)).rows,
      );
      expect(rows, `contesto ${context.subdomain}`).toEqual([]);
    }
    // Preparativi: senza contesto lo stesso invito si trova.
    expect(await lookup(invitation.hash)).toEqual([lookupRow(invitation)]);
  });
});

describe('invitation_claim', () => {
  it('ACC-020 OPS-020: riserva un invito valido una volta sola: la prima chiamata restituisce la riga e scrive claimed_at = now(), la seconda subito dopo nessuna riga e claimed_at non cambia; nessuna riga di audit_log', async () => {
    const shop = await newShop('claim');
    const invitation = await insertInvitation(shop, { role: 'owner' });

    const before = await databaseNow();
    expect(await claim(invitation.hash), 'prima riserva').toEqual([claimRow(invitation)]);
    const after = await databaseNow();
    const claimedAt = await claimedAtOf(invitation.id);
    expect(claimedAt, 'claimed_at scritta').not.toBeNull();
    expect(claimedAt!.getTime(), 'non prima della riserva').toBeGreaterThanOrEqual(before.getTime());
    expect(claimedAt!.getTime(), 'non dopo la riserva').toBeLessThanOrEqual(after.getTime());

    expect(await claim(invitation.hash), 'seconda riserva').toEqual([]);
    expect(await claimedAtOf(invitation.id), 'claimed_at dopo la seconda riserva').toEqual(claimedAt);
    expect(await shopAudit(owner(), shop.id), 'registro del negozio').toEqual([]);
  });

  it('ACC-020: una riserva di 9 minuti fa blocca ancora; una di 11 minuti fa si riprende, con claimed_at rinnovata', async () => {
    const shop = await newShop('claim-dieci');
    const invitation = await insertInvitation(shop, { claimedSecondsAgo: 9 * MINUTE_SECONDS });
    const recent = await claimedAtOf(invitation.id);
    expect(await claim(invitation.hash), 'riservato 9 minuti fa').toEqual([]);
    expect(await claimedAtOf(invitation.id), 'claimed_at di 9 minuti fa').toEqual(recent);

    await backdateClaim(invitation.id, 11 * MINUTE_SECONDS);
    const old = await claimedAtOf(invitation.id);
    const before = await databaseNow();
    expect(await claim(invitation.hash), 'riservato 11 minuti fa').toEqual([claimRow(invitation)]);
    const renewed = await claimedAtOf(invitation.id);
    expect(renewed!.getTime(), 'claimed_at rinnovata').toBeGreaterThanOrEqual(before.getTime());
    expect(renewed!.getTime()).toBeGreaterThan(old!.getTime());
  });

  it('ACC-020: non riserva un invito scaduto, accettato, di un negozio closed o sconosciuto: nessuna riga e claimed_at resta nullo', async () => {
    const shop = await newShop('claim-no');
    const closedShop = await newShop('claim-chiuso', { status: 'closed' });
    const cases = [
      { label: 'scaduto', invitation: await insertInvitation(shop, { expiresInSeconds: -1 }) },
      { label: 'accettato', invitation: await insertInvitation(shop, { accepted: true }) },
      { label: 'negozio closed', invitation: await insertInvitation(closedShop) },
    ];
    for (const { label, invitation } of cases) {
      expect(await claim(invitation.hash), label).toEqual([]);
      expect(await claimedAtOf(invitation.id), `${label}: claimed_at`).toBeNull();
    }
    expect(await claim(sha256(newToken())), 'hash sconosciuto').toEqual([]);
    const valid = await insertInvitation(shop);
    expect(await claim(valid.token), 'token in chiaro al posto dell’hash').toEqual([]);
    expect(await claimedAtOf(valid.id), 'token in chiaro: claimed_at').toBeNull();
  });

  it('ACC-020: dentro una withShop, con il contesto del negozio dell’invito, non restituisce righe e non scrive claimed_at', async () => {
    const shop = await newShop('claim-ctx');
    const invitation = await insertInvitation(shop);
    const rows = await withShop(
      { shopId: shop.id, userId: 'prova-contesto', actor: 'user' },
      async (tx) => (await tx.execute<ClaimRow>(sql`SELECT * FROM public.invitation_claim(${invitation.hash})`)).rows,
    );
    expect(rows).toEqual([]);
    expect(await claimedAtOf(invitation.id), 'claimed_at dopo la chiamata con il contesto').toBeNull();
    // Preparativi: senza contesto la riserva riesce.
    expect(await claim(invitation.hash)).toEqual([claimRow(invitation)]);
  });

  it('ACC-020: 20 invitation_claim simultanei dello stesso hash, da 20 connessioni di app_user in attesa dietro la riga bloccata dal proprietario, restituiscono una sola riga in tutto', async () => {
    const shop = await newShop('claim-venti');
    const invitation = await insertInvitation(shop);
    const clients = Array.from({ length: CLAIMERS }, () => new Client({ connectionString: testDatabaseUrl('app') }));
    for (const client of clients) client.on('error', () => undefined);
    let locker: PoolClient | undefined;
    let settled: Promise<ClaimOutcome[]> | undefined;
    let waited = false;
    try {
      await Promise.all(clients.map((client) => client.connect()));
      locker = await owner().connect();
      await locker.query('BEGIN');
      const locked = await locker.query('SELECT id FROM public.invitations WHERE id = $1::uuid FOR UPDATE', [
        invitation.id,
      ]);
      expect(locked.rowCount, 'riga dell’invito bloccata dal proprietario').toBe(1);
      const pid = (await locker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      let finished = 0;
      settled = Promise.all(
        clients.map((client) =>
          client
            .query<ClaimRow>('SELECT * FROM public.invitation_claim($1)', [invitation.hash])
            .then(
              (result): ClaimOutcome => ({ ok: true, rows: result.rows }),
              (error: unknown): ClaimOutcome => ({ ok: false, error }),
            )
            .finally(() => {
              finished += 1;
            }),
        ),
      );
      waited = await waitForWaiters(pid, CLAIMERS, () => finished === CLAIMERS);
    } finally {
      if (locker !== undefined) {
        try {
          await locker.query('ROLLBACK');
          locker.release();
        } catch (error) {
          // Una connessione che non annulla la transazione si scarta: chiusa, toglie comunque i suoi blocchi.
          locker.release(error instanceof Error ? error : true);
        }
      }
      // Tolto il blocco, le chiamate partite finiscono prima di chiudere le connessioni.
      if (settled !== undefined) await settled;
      await Promise.all(clients.map((client) => client.end().catch(() => undefined)));
    }
    if (settled === undefined) throw new Error('le chiamate di invitation_claim non sono partite');
    const outcomes = await settled;
    // Un errore delle chiamate (per esempio la funzione che manca) risale così com'è.
    const failure = outcomes.find((outcome) => !outcome.ok);
    if (failure !== undefined && !failure.ok) throw failure.error;
    expect(waited, 'le 20 chiamate aspettano la riga bloccata dal proprietario').toBe(true);
    const rows = outcomes.flatMap((outcome) => (outcome.ok ? outcome.rows : []));
    expect(rows, 'una sola riserva riuscita').toEqual([claimRow(invitation)]);
    expect(await claimedAtOf(invitation.id), 'claimed_at scritta').not.toBeNull();
  });
});
