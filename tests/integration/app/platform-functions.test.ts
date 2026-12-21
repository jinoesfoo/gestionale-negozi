import type { Pool, PoolClient } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { closeRolePools, rolePool } from '../../fixtures/db';

// Test generico NEG-006 (02 NEG-006 e NEG-T02, note (7) e (18) del piano): ogni funzione SECURITY DEFINER dello schema
// public deve essere nell'elenco di 02 §Funzioni di piattaforma, e ogni funzione dell'elenco che esiste deve avere le
// proprietà dell'elenco: SECURITY DEFINER, proprietario app_owner, search_path = public, pg_temp, nessun EXECUTE a
// PUBLIC, e come destinatari espliciti di proacl (esclusi il proprietario e i superuser, che hanno sempre EXECUTE)
// esattamente i ruoli della colonna "Ruoli", senza WITH GRANT OPTION. Una funzione dell'elenco non ancora creata (il suo
// compito è più avanti) è ammessa. Chi aggiunge una funzione all'elenco della specifica la aggiunge anche qui: il test
// fallisce appena la funzione esiste nel database. Le firme si risolvono con to_regprocedure, che accetta anche gli
// alias dei tipi (int, timestamptz). Da ADM-T01 admin_create_shop è quella vera della migrazione (la preparazione
// globale non crea più la versione provvisoria di NEG-T02). Il controllo è una funzione che riceve un client, provata
// anche sul caso che deve fallire, in una transazione del proprietario poi annullata.

type Role = 'app_user' | 'app_worker';
const U: Role[] = ['app_user'];
const W: Role[] = ['app_worker'];
const UW: Role[] = ['app_user', 'app_worker'];

/** 02 §Funzioni di piattaforma: firma (nome e tipi degli argomenti) e colonna "Ruoli" (U = app_user, W = app_worker). */
const PLATFORM_FUNCTIONS: readonly (readonly [signature: string, roles: Role[]])[] = [
  ['resolve_host(text)', U],
  ['shops_for_user()', U],
  ['shop_touch_activity(uuid)', U],
  ['is_platform_admin(text)', U],
  ['platform_admin_since(text)', U],
  ['admin_enrollment_claim(text)', U],
  ['invitation_lookup(text)', U],
  ['invitation_claim(text)', U],
  ['shop_id_for_stripe_customer(text)', W],
  ['billing_attach_checkout(uuid, text, text)', U],
  ['billing_customer_for_shop(uuid)', U],
  ['billing_apply_state(uuid, jsonb, text, jsonb)', W],
  ['billing_sync_modules(uuid, jsonb)', W],
  ['stripe_event_record(text, text, text)', U],
  ['stripe_events_pending_customers(interval)', W],
  ['stripe_events_set_customer(text, text)', W],
  ['stripe_events_exhausted()', W],
  ['stripe_events_pending(text)', W],
  ['stripe_events_mark(jsonb)', W],
  ['stripe_disputes_with_failure(text[])', W],
  ['billing_state_for_update(uuid)', W],
  ['platform_config_get()', UW],
  ['shops_in_billing_sweep()', W],
  ['shops_close_inactive_trials(int)', W],
  ['admin_grant_module(uuid, text, text, timestamptz)', U],
  ['admin_revoke_module(uuid, text)', U],
  ['admin_close_shop(uuid, text)', U],
  ['admin_reopen_shop(uuid)', U],
  ['shops_to_purge(int)', W],
  ['purge_shop(uuid)', W],
  ['shops_purge_notice_release(uuid)', W],
  ['trials_ending(int)', W],
  ['admin_create_shop(text, text, text, text, text, text, text, jsonb, boolean)', U],
  ['admin_list_shops(text, int, int)', U],
  ['admin_shop_summary(uuid)', U],
  ['admin_list_sdi_invoices(text, int, int)', U],
  ['admin_list_archived_invoices(text, int, int)', U],
  ['sdi_invoices_pending_status()', W],
  ['sdi_invoices_stale(int)', UW],
  ['sdi_document_number_next(int)', W],
  ['sdi_invoices_without_files(int)', W],
  ['two_factor_purge_unverified()', W],
  ['audit_platform(text, text, text, text, text, jsonb, jsonb, inet, text)', UW],
  ['admin_platform_audit(jsonb, int, int)', U],
  ['audit_redact_old_ips(int)', W],
  ['exports_to_expire()', W],
];

/**
 * Le funzioni dei compiti già chiusi (FON-T10, NEG-T01) e di NEG-T02: devono esistere. Chi crea una funzione dell'elenco
 * la aggiunge anche qui (ADM-T01 per admin_create_shop, nota (7) di NEG-T02).
 */
const MUST_EXIST = [
  'audit_platform(text, text, text, text, text, jsonb, jsonb, inet, text)',
  'platform_config_get()',
  'resolve_host(text)',
  // ACC-T01.
  'is_platform_admin(text)',
  // ACC-T04: la pulizia delle righe di twoFactor non verificate, chiamata da auth.cleanupLoginFailures (03 ACC-008).
  'two_factor_purge_unverified()',
  // ACC-T05.
  'shops_for_user()',
  'shop_touch_activity(uuid)',
  // ACC-T06: la lettura e la riserva dell'invito (03 r. 171-174; 02 §Funzioni di piattaforma).
  'invitation_lookup(text)',
  'invitation_claim(text)',
  // ADM-T01: la data di nomina, la riserva del link di registrazione della passkey e la creazione del negozio
  // definitiva (07 §Area e accesso; note (6), (7) e (16) di NEG-T02).
  'platform_admin_since(text)',
  'admin_enrollment_claim(text)',
  'admin_create_shop(text, text, text, text, text, text, text, jsonb, boolean)',
  // MOD-T02: la prenotazione dei promemoria delle prove (04 MOD-008; nota (2) del piano).
  'trials_ending(int)',
  // BIL-T02: il negozio del cliente Stripe, il cliente del negozio con il blocco del Checkout, il salvataggio di
  // cliente e sessione del Checkout e la registrazione degli eventi del webhook (05 §Endpoint; nota «Funzioni» del
  // piano).
  'shop_id_for_stripe_customer(text)',
  'billing_customer_for_shop(uuid)',
  'billing_attach_checkout(uuid, text, text)',
  'stripe_event_record(text, text, text)',
  // BIL-T05: lo stato di fatturazione, i moduli dalle voci Stripe e gli eventi del worker (05 §Lavoro `billing.sync` e
  // §Lavori periodici; nota «Funzioni» del piano, con stripe_disputes_with_failure, decisione 2, e
  // billing_state_for_update, correzione 7 della revisione).
  'billing_apply_state(uuid, jsonb, text, jsonb)',
  'billing_sync_modules(uuid, jsonb)',
  'stripe_events_pending(text)',
  'stripe_events_mark(jsonb)',
  'stripe_events_pending_customers(interval)',
  'stripe_events_set_customer(text, text)',
  'stripe_events_exhausted()',
  'stripe_disputes_with_failure(text[])',
  'billing_state_for_update(uuid)',
  // BIL-T07: i negozi del controllo orario billing.sweep (05 §Lavori periodici; 02, riga 144).
  'shops_in_billing_sweep()',
  // BIL-T09: i negozi da avvisare o cancellare, la cancellazione e il rilascio dell'avviso non accodato (05 BIL-013;
  // note del piano, decisioni 1, 2, 3 e 14; 02, righe 150-152).
  'shops_to_purge(int)',
  'purge_shop(uuid)',
  'shops_purge_notice_release(uuid)',
  // BIL-T11: le righe da interrogare o riaccodare, quelle da segnalare, le fatture archiviate dei negozi cancellati e il
  // contatore dei numeri dei documenti (05 BIL-016 e note del piano di BIL-T11, decisione 2; 02, righe 158-161).
  'sdi_invoices_pending_status()',
  'sdi_invoices_stale(int)',
  'admin_list_archived_invoices(text, int, int)',
  'sdi_document_number_next(int)',
  // Piano rivisto di BIL-T11 (R4 e R5): le righe senza i file salvati nell'archivio (02, riga di
  // sdi_invoices_without_files).
  'sdi_invoices_without_files(int)',
  // ADM-T03: le letture del pannello (elenco e dettaglio dei negozi, fatture elettroniche), le scritture dei moduli in
  // prova o in omaggio, la chiusura e la riapertura dal pannello e la chiusura dei negozi in prova inattivi (07 ADM-004,
  // ADM-005, ADM-006, ADM-012, ADM-013 e ADM-014; 02, righe 145-149 e 155-157; nota (2) del piano di ADM-T03).
  'admin_list_shops(text, int, int)',
  'admin_shop_summary(uuid)',
  'admin_list_sdi_invoices(text, int, int)',
  'admin_grant_module(uuid, text, text, timestamptz)',
  'admin_revoke_module(uuid, text)',
  'admin_close_shop(uuid, text)',
  'admin_reopen_shop(uuid)',
  'shops_close_inactive_trials(int)',
  // OPS-T08: la lettura del registro di piattaforma, l'oscuramento degli IP e le esportazioni da cancellare (08 OPS-022,
  // OPS-023, OPS-031; 02, righe 165-167; nota del piano di OPS-T08, decisione 2). shops_to_purge resta (sostituita).
  'admin_platform_audit(jsonb, int, int)',
  'audit_redact_old_ips(int)',
  'exports_to_expire()',
];

const SIGNATURES = PLATFORM_FUNCTIONS.map(([signature]) => signature);
const owner = () => rolePool('owner');

/** Un client del proprietario: il pool, oppure una connessione presa dal pool per una transazione. */
type OwnerClient = Pool | PoolClient;

afterAll(async () => {
  await closeRolePools();
});

/** Firma dell'elenco → oid della funzione nel database, o null se non esiste ancora. */
async function resolveSignatures(client: OwnerClient): Promise<Map<string, string | null>> {
  const result = await client.query<{ signature: string; oid: string | null }>(
    `SELECT s AS signature, to_regprocedure('public.' || s)::oid::text AS oid FROM unnest($1::text[]) AS s`,
    [SIGNATURES],
  );
  return new Map(result.rows.map((row) => [row.signature, row.oid]));
}

interface FunctionRow {
  oid: string;
  name: string;
  definer: boolean;
  owner: string;
  config: string[];
  default_acl: boolean;
  grants: string[];
}

/** Proprietà delle funzioni indicate: i permessi espliciti esclusi il proprietario e i superuser, in ordine. */
async function functionProperties(client: OwnerClient, oids: string[]): Promise<FunctionRow[]> {
  const result = await client.query<FunctionRow>(
    `SELECT p.oid::text AS oid, p.proname || '(' || oidvectortypes(p.proargtypes) || ')' AS name,
            p.prosecdef AS definer, pg_get_userbyid(p.proowner)::text AS owner, coalesce(p.proconfig, '{}') AS config,
            p.proacl IS NULL AS default_acl,
            coalesce((SELECT array_agg(g.entry ORDER BY g.entry)
                        FROM (SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee)::text END
                                     || ' ' || a.privilege_type
                                     || CASE WHEN a.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END AS entry
                                FROM aclexplode(p.proacl) a LEFT JOIN pg_roles r ON r.oid = a.grantee
                               WHERE a.grantee <> p.proowner AND NOT coalesce(r.rolsuper, false)) AS g),
                     '{}') AS grants
       FROM pg_proc p WHERE p.oid = ANY($1::oid[])`,
    [oids],
  );
  return result.rows;
}

/** Il controllo di NEG-006 sul catalogo visto dal client: l'elenco delle violazioni, vuoto se tutto è in regola. */
async function checkPlatformFunctions(client: OwnerClient): Promise<string[]> {
  const resolved = await resolveSignatures(client);
  const listed = new Map([...resolved].flatMap(([signature, oid]) => (oid === null ? [] : [[oid, signature]])));
  const violations: string[] = [];

  const definers = await client.query<{ oid: string; name: string }>(
    `SELECT p.oid::text AS oid, p.proname || '(' || oidvectortypes(p.proargtypes) || ')' AS name
       FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef ORDER BY 2`,
  );
  for (const row of definers.rows) {
    if (!listed.has(row.oid)) violations.push(`${row.name}: SECURITY DEFINER ma non nell'elenco di 02`);
  }

  const roles = new Map(PLATFORM_FUNCTIONS.map(([signature, list]) => [signature, list]));
  for (const fn of await functionProperties(client, [...listed.keys()])) {
    const signature = listed.get(fn.oid)!;
    const expected = roles
      .get(signature)!
      .map((role) => `${role} EXECUTE`)
      .sort();
    if (!fn.definer) violations.push(`${fn.name}: non è SECURITY DEFINER`);
    if (fn.owner !== 'app_owner') violations.push(`${fn.name}: proprietario ${fn.owner}`);
    if (!fn.config.includes('search_path=public, pg_temp')) {
      violations.push(`${fn.name}: search_path non impostato a public, pg_temp`);
    }
    if (fn.default_acl) violations.push(`${fn.name}: permessi predefiniti (PUBLIC ha EXECUTE)`);
    const grants = [...fn.grants].sort();
    if (JSON.stringify(grants) !== JSON.stringify(expected)) {
      violations.push(`${fn.name}: permessi ${JSON.stringify(grants)} invece di ${JSON.stringify(expected)}`);
    }
  }
  return violations;
}

describe('funzioni di piattaforma', () => {
  it('NEG-006 BIL-013 BIL-016: l’elenco trascritto ha 46 firme distinte (BIL-T11 aggiunge sdi_document_number_next e, con il piano rivisto, sdi_invoices_without_files), con tipi che esistono in PostgreSQL', async () => {
    expect(new Set(SIGNATURES).size).toBe(46);
    const types = [
      ...new Set(
        SIGNATURES.flatMap((signature) =>
          signature
            .slice(signature.indexOf('(') + 1, -1)
            .split(',')
            .map((type) => type.trim())
            .filter((type) => type !== ''),
        ),
      ),
    ];
    const result = await owner().query<{ type: string }>(
      'SELECT t AS type FROM unnest($1::text[]) AS t WHERE to_regtype(t) IS NULL',
      [types],
    );
    expect(result.rows).toEqual([]);
  });

  it('NEG-006: ogni funzione SECURITY DEFINER di public è nell’elenco, e ogni funzione dell’elenco che esiste ne ha proprietà e ruoli', async () => {
    expect(await checkPlatformFunctions(owner())).toEqual([]);
  });

  it('NEG-006: il controllo segnala una funzione SECURITY DEFINER estranea all’elenco e una funzione dell’elenco senza SECURITY DEFINER e con EXECUTE a PUBLIC', async () => {
    const client = await owner().connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `CREATE FUNCTION public.neg_t02_estranea() RETURNS int LANGUAGE sql SECURITY DEFINER
           SET search_path = public, pg_temp AS 'SELECT 1'`,
      );
      await client.query('ALTER FUNCTION public.platform_config_get() SECURITY INVOKER');
      await client.query('GRANT EXECUTE ON FUNCTION public.platform_config_get() TO PUBLIC');
      const violations = await checkPlatformFunctions(client);
      expect(violations).toContain("neg_t02_estranea(): SECURITY DEFINER ma non nell'elenco di 02");
      expect(violations).toContain('platform_config_get(): non è SECURITY DEFINER');
      expect(
        violations.some((v) => v.startsWith('platform_config_get(): permessi') && v.includes('PUBLIC EXECUTE')),
      ).toBe(true);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    // Il catalogo condiviso non conserva nulla della prova.
    expect(await checkPlatformFunctions(owner())).toEqual([]);
  });

  it('NEG-006 NEG-012 ACC-020 ADM-011 MOD-008 BIL-002 BIL-006 BIL-008 BIL-009 BIL-018 BIL-011 BIL-013 BIL-016 ADM-004 ADM-005 ADM-006 ADM-012 ADM-013 ADM-014 OPS-022 OPS-023 OPS-031: le funzioni dei compiti già chiusi, di NEG-T02, di ACC-T01, di ACC-T04, di ACC-T05, di ACC-T06, di ADM-T01, di MOD-T02, di BIL-T02, di BIL-T05, di BIL-T07, di BIL-T09, di BIL-T11, di ADM-T03 e di OPS-T08 esistono (audit_platform, platform_config_get, resolve_host, is_platform_admin, two_factor_purge_unverified, shops_for_user, shop_touch_activity, invitation_lookup, invitation_claim, platform_admin_since, admin_enrollment_claim, admin_create_shop, trials_ending, shop_id_for_stripe_customer, billing_customer_for_shop, billing_attach_checkout, stripe_event_record, billing_apply_state, billing_sync_modules, stripe_events_pending, stripe_events_mark, stripe_events_pending_customers, stripe_events_set_customer, stripe_events_exhausted, stripe_disputes_with_failure, billing_state_for_update, shops_in_billing_sweep, shops_to_purge, purge_shop, shops_purge_notice_release, sdi_invoices_pending_status, sdi_invoices_stale, admin_list_archived_invoices, sdi_document_number_next, sdi_invoices_without_files, admin_list_shops, admin_shop_summary, admin_list_sdi_invoices, admin_grant_module, admin_revoke_module, admin_close_shop, admin_reopen_shop, shops_close_inactive_trials, admin_platform_audit, audit_redact_old_ips, exports_to_expire)', async () => {
    const resolved = await resolveSignatures(owner());
    expect(MUST_EXIST.filter((signature) => resolved.get(signature) === null)).toEqual([]);
  });
});
