import { afterAll, describe, expect, it } from 'vitest';
import {
  effectiveTableGrants,
  existingSchemas,
  ownedObjects,
  roleStandings,
  RUNTIME_ROLES,
  tablesOf,
} from '@/server/db/isolation/catalog';
import { grantKey, membershipViolations, ownershipViolations, privilegeViolations } from '@/server/db/isolation/checks';
import { TABLE_PRIVILEGES } from '@/server/db/isolation/privileges.allowlist';
import { closeRolePools, rolePool } from '../../fixtures/db';

// Test dei permessi NEG-012 (02 NEG-012 e NEG-T05, note (3)–(5) del piano; 00 R-DATI-4): i permessi effettivi di
// app_user, app_worker e app_jobs su ogni tabella dello schema public, sulle sue colonne e sugli schemi public e pgboss
// coincidono con l'elenco consentito di src/server/db/isolation/privileges.allowlist.ts, che usa anche isolation-check
// (BIL-T09). Una tabella esistente senza voce nell'elenco fa fallire; una voce per una tabella che non esiste ancora è
// ammessa. Le tabelle di pgboss (proprietario app_jobs) non danno permessi ad app_user e app_worker. Nota (10) del piano:
// nessun permesso dei ruoli di runtime è concedibile (WITH GRANT OPTION), e nessun ruolo di runtime è proprietario, o
// membro del proprietario, di public e delle sue relazioni, né (tranne app_jobs) di pgboss e delle sue relazioni. I
// controlli sono funzioni che ricevono un client, provate anche sul caso che deve fallire: in una transazione del
// proprietario annullata, oppure, per i proprietari, con app_owner al posto dei ruoli di runtime, perché app_owner non ha
// CREATEROLE e non può dare un ruolo né cedere un oggetto. Nota (11)(a): nessun ruolo di runtime è superuser né membro di
// un altro ruolo (compresi i ruoli predefiniti pg_*), perché quei permessi non hanno voci nel catalogo letto sopra; il
// caso che deve fallire usa pg_monitor e il superuser che ha creato il database. Dal piano di BIL-T09 (05, decisione 8)
// i controlli stanno in src/server/db/isolation/checks.ts (privilegeViolations, ownershipViolations,
// membershipViolations) e la lettura del catalogo in src/server/db/isolation/catalog.ts. privilegeViolations comprende
// tutto quello che controllava checkPrivileges, la funzione che stava in questo file: i permessi su tabelle e colonne
// di public, sugli schemi public e pgboss e sulle tabelle di pgboss, i proprietari (ownershipViolations) e le
// appartenenze (membershipViolations) dei ruoli di runtime; così isolation-check (collaudo C12), che chiama solo
// privilegeViolations, esegue tutto NEG-012 con lo stesso codice della CI. Il test principale controlla anche, una per
// una, le parti che la transazione annullata del caso che deve fallire non può alterare (app_owner non dà ruoli, non
// cede oggetti e non possiede pgboss): proprietari, appartenenze e permessi sulle tabelle di pgboss.

const owner = () => rolePool('owner');

afterAll(async () => {
  await closeRolePools();
});

describe('permessi dei ruoli di runtime', () => {
  it('NEG-012: i permessi effettivi di app_user, app_worker e app_jobs su tabelle e colonne di public, sugli schemi public e pgboss e sulle tabelle di pgboss coincidono con l’elenco consentito', async () => {
    expect(await privilegeViolations(owner())).toEqual([]);
    // Le parti che privilegeViolations comprende, una per una, con i ruoli di runtime predefiniti.
    expect(await ownershipViolations(owner())).toEqual([]);
    expect(await membershipViolations(owner())).toEqual([]);
    expect(await effectiveTableGrants(owner(), 'pgboss', ['app_user', 'app_worker'])).toEqual([]);
  });

  it('NEG-012: la lettura del catalogo vede le tabelle di oggi, lo schema pgboss e i permessi per colonna (controllo positivo)', async () => {
    const tables = await tablesOf(owner(), 'public');
    expect(tables).toEqual(expect.arrayContaining(['audit_log', 'email_suppressions', 'platform_config', 'shops']));
    for (const table of ['audit_log', 'email_suppressions', 'platform_config', 'shops']) {
      expect(TABLE_PRIVILEGES, table).toHaveProperty(table);
    }
    expect(await existingSchemas(owner(), ['public', 'pgboss'])).toEqual(['pgboss', 'public']);
    const grants = (await effectiveTableGrants(owner(), 'public')).map(grantKey);
    expect(grants).toEqual(
      expect.arrayContaining(['shops app_user UPDATE (name)', 'audit_log app_worker INSERT', 'shops app_user SELECT']),
    );
    expect(grants.filter((grant) => grant.split(' ')[1] === 'app_jobs')).toEqual([]);
    // La lettura dei proprietari vede app_jobs proprietario di pgboss (il caso ammesso).
    expect(await ownedObjects(owner(), ['pgboss'], ['app_jobs'])).toContainEqual({
      schema: 'pgboss',
      relation: null,
      role: 'app_jobs',
      owner: 'app_jobs',
    });
  });

  it('NEG-012: la lettura del catalogo vede le tabelle di ACC-T01, ognuna con la sua voce, e il SELECT per colonna di app_worker su "user" (controllo positivo)', async () => {
    const accessTables = [
      'user',
      'session',
      'account',
      'verification',
      'rateLimit',
      'memberships',
      'platform_admins',
      'known_logins',
      'login_failures',
    ];
    expect(await tablesOf(owner(), 'public')).toEqual(expect.arrayContaining(accessTables));
    for (const table of accessTables) expect(TABLE_PRIVILEGES, table).toHaveProperty(table);
    const grants = (await effectiveTableGrants(owner(), 'public')).map(grantKey);
    expect(grants).toEqual(
      expect.arrayContaining([
        'user app_worker SELECT (email)',
        'user app_worker SELECT (id)',
        'user app_worker SELECT (name)',
        'session app_user DELETE',
        'login_failures app_worker DELETE',
      ]),
    );
    expect(grants.filter((grant) => grant.startsWith('platform_admins '))).toEqual([]);
  });

  it('NEG-012: la lettura del catalogo vede le tabelle twoFactor e passkey di ACC-T03, ognuna con la sua voce: app_user le legge e le scrive, app_worker niente (controllo positivo)', async () => {
    const factorTables = ['twoFactor', 'passkey'];
    expect(await tablesOf(owner(), 'public')).toEqual(expect.arrayContaining(factorTables));
    for (const table of factorTables) expect(TABLE_PRIVILEGES, table).toHaveProperty(table);
    const grants = (await effectiveTableGrants(owner(), 'public')).map(grantKey);
    for (const table of factorTables) {
      for (const privilege of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
        expect(grants, `${table} app_user ${privilege}`).toContain(`${table} app_user ${privilege}`);
      }
      expect(
        grants.filter((grant) => grant.startsWith(`${table} app_worker`)),
        table,
      ).toEqual([]);
      expect(
        grants.filter((grant) => grant.startsWith(`${table} app_jobs`)),
        table,
      ).toEqual([]);
    }
  });

  it('NEG-012 ADM-011: la lettura del catalogo vede la tabella admin_enrollment_tokens di ADM-T01, con la sua voce vuota: nessun permesso ai ruoli di runtime (controllo positivo)', async () => {
    expect(await tablesOf(owner(), 'public')).toContain('admin_enrollment_tokens');
    expect(TABLE_PRIVILEGES).toHaveProperty('admin_enrollment_tokens');
    expect(TABLE_PRIVILEGES.admin_enrollment_tokens).toEqual({});
    const grants = (await effectiveTableGrants(owner(), 'public')).map(grantKey);
    expect(grants.filter((grant) => grant.startsWith('admin_enrollment_tokens '))).toEqual([]);
  });

  it('NEG-012 MOD-001: la lettura del catalogo vede la tabella modules di MOD-T01, con il solo SELECT di app_user e di app_worker (controllo positivo)', async () => {
    expect(await tablesOf(owner(), 'public')).toContain('modules');
    expect(TABLE_PRIVILEGES.modules).toEqual({ app_user: { table: ['SELECT'] }, app_worker: { table: ['SELECT'] } });
    const grants = (await effectiveTableGrants(owner(), 'public')).map(grantKey);
    expect(grants.filter((grant) => grant.startsWith('modules ')).sort()).toEqual([
      'modules app_user SELECT',
      'modules app_worker SELECT',
    ]);
  });

  it('NEG-012 MOD-009: la lettura del catalogo vede la tabella shop_modules di MOD-T02, con il solo SELECT di app_user e di app_worker, nessuna scrittura (controllo positivo)', async () => {
    expect(await tablesOf(owner(), 'public')).toContain('shop_modules');
    expect(TABLE_PRIVILEGES.shop_modules).toEqual({
      app_user: { table: ['SELECT'] },
      app_worker: { table: ['SELECT'] },
    });
    const grants = (await effectiveTableGrants(owner(), 'public')).map(grantKey);
    expect(grants.filter((grant) => grant.startsWith('shop_modules ')).sort()).toEqual([
      'shop_modules app_user SELECT',
      'shop_modules app_worker SELECT',
    ]);
  });

  it('NEG-012 BIL-002 BIL-006: la lettura del catalogo vede le tabelle subscriptions e stripe_events di BIL-T02: subscriptions con il solo SELECT di app_user e di app_worker, stripe_events con la voce vuota e nessun permesso, e nessun permesso per colonna sulle colonne di stato di shops aggiunte da BIL-T02 (controllo positivo)', async () => {
    expect(await tablesOf(owner(), 'public')).toEqual(expect.arrayContaining(['subscriptions', 'stripe_events']));
    expect(TABLE_PRIVILEGES.subscriptions).toEqual({
      app_user: { table: ['SELECT'] },
      app_worker: { table: ['SELECT'] },
    });
    expect(TABLE_PRIVILEGES.stripe_events).toEqual({});
    const grants = (await effectiveTableGrants(owner(), 'public')).map(grantKey);
    expect(grants.filter((grant) => grant.startsWith('subscriptions ')).sort()).toEqual([
      'subscriptions app_user SELECT',
      'subscriptions app_worker SELECT',
    ]);
    expect(grants.filter((grant) => grant.startsWith('stripe_events '))).toEqual([]);
    expect(
      grants.filter((grant) => grant.includes('(suspended_at)') || grant.includes('(failure_reminder_sent_at)')),
    ).toEqual([]);
  });

  it('NEG-012 ADM-009: la lettura del catalogo vede le tabelle operative ops_backup_runs e ops_host_metrics di ADM-T07, con il solo SELECT di app_user (controllo positivo)', async () => {
    const opsTables = ['ops_backup_runs', 'ops_host_metrics'];
    expect(await tablesOf(owner(), 'public')).toEqual(expect.arrayContaining(opsTables));
    const grants = (await effectiveTableGrants(owner(), 'public')).map(grantKey);
    for (const table of opsTables) {
      expect(TABLE_PRIVILEGES[table], table).toEqual({ app_user: { table: ['SELECT'] } });
      expect(
        grants.filter((grant) => grant.startsWith(`${table} `)),
        table,
      ).toEqual([`${table} app_user SELECT`]);
    }
  });

  // OPS-T08 (08 §Esportazione; 00 §6): app_user legge e inserisce con le sole colonne shop_id e requested_by; stato,
  // chiave, dimensione e scadenza li scrive app_worker, che legge e aggiorna solo quelle quattro colonne; nessun DELETE.
  it('NEG-012 OPS-030 OPS-031: la lettura del catalogo vede la tabella exports di OPS-T08, con la sua voce: app_user SELECT e INSERT (shop_id, requested_by), app_worker SELECT e UPDATE (status, object_key, size_bytes, expires_at), nessun DELETE né altro permesso (controllo positivo)', async () => {
    expect(await tablesOf(owner(), 'public')).toContain('exports');
    expect(TABLE_PRIVILEGES).toHaveProperty('exports');
    const grants = (await effectiveTableGrants(owner(), 'public')).map(grantKey);
    expect(grants.filter((grant) => grant.startsWith('exports ')).sort()).toEqual([
      'exports app_user INSERT (requested_by)',
      'exports app_user INSERT (shop_id)',
      'exports app_user SELECT',
      'exports app_worker SELECT',
      'exports app_worker UPDATE (expires_at)',
      'exports app_worker UPDATE (object_key)',
      'exports app_worker UPDATE (size_bytes)',
      'exports app_worker UPDATE (status)',
    ]);
  });

  it('NEG-012: il controllo segnala un permesso in più, un permesso mancante, una tabella senza voce, un permesso in più e uno mancante sullo schema e i permessi concedibili', async () => {
    const client = await owner().connect();
    try {
      await client.query('BEGIN');
      await client.query('GRANT DELETE ON public.audit_log TO app_user');
      await client.query('REVOKE INSERT ON public.audit_log FROM app_worker');
      await client.query('CREATE TABLE public.neg_t05_senza_voce (x int)');
      await client.query('GRANT CREATE ON SCHEMA public TO app_worker');
      await client.query('GRANT SELECT ON public.audit_log TO app_user WITH GRANT OPTION');
      await client.query('GRANT USAGE ON SCHEMA public TO app_worker WITH GRANT OPTION');
      // roles.sql.tpl toglie a PUBLIC ogni permesso sullo schema public: senza la sua voce app_user non ha più USAGE.
      await client.query('REVOKE USAGE ON SCHEMA public FROM app_user');
      const violations = await privilegeViolations(client);
      expect(violations).toEqual(
        expect.arrayContaining([
          'audit_log app_user DELETE: permesso in più',
          'audit_log app_worker INSERT: permesso mancante',
          "neg_t05_senza_voce: tabella senza voce nell'elenco consentito",
          'schema public app_worker CREATE: permesso in più',
          'schema public app_user USAGE: permesso mancante',
          'audit_log app_user SELECT: concedibile',
          'schema public app_worker USAGE: concedibile',
        ]),
      );
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    // Il catalogo condiviso non conserva nulla della prova.
    expect(await privilegeViolations(owner())).toEqual([]);
  });

  it('NEG-012: il controllo dei proprietari segnala un ruolo proprietario dello schema public e delle sue tabelle, e non app_jobs proprietario di pgboss', async () => {
    expect(await ownershipViolations(owner(), ['app_owner'])).toEqual(
      expect.arrayContaining([
        'schema public app_owner: proprietario o membro del proprietario app_owner',
        'public.audit_log app_owner: proprietario o membro del proprietario app_owner',
      ]),
    );
    expect(await ownershipViolations(owner(), ['app_jobs'])).toEqual([]);
  });

  it('NEG-012: il controllo delle appartenenze segnala un ruolo membro di un altro ruolo e un superuser, e legge tutti i ruoli di runtime', async () => {
    const bootstrap = await owner().query<{ name: string }>(
      'SELECT rolname::text AS name FROM pg_roles WHERE oid = 10',
    );
    const superuser = bootstrap.rows[0]?.name;
    expect(superuser).toBeDefined();
    expect(await membershipViolations(owner(), ['pg_monitor', superuser!])).toEqual(
      expect.arrayContaining(['ruolo pg_monitor: membro di pg_read_all_stats', `ruolo ${superuser}: superuser`]),
    );
    // Controllo positivo: la lettura trova i tre ruoli di runtime (un ruolo assente non darebbe violazioni).
    expect((await roleStandings(owner(), RUNTIME_ROLES)).map((standing) => standing.role)).toEqual([
      'app_jobs',
      'app_user',
      'app_worker',
    ]);
  });
});
