import { describe, expect, it } from 'vitest';
import {
  type RoleGrants,
  SCHEMA_PRIVILEGES,
  TABLE_PRIVILEGES,
  type TableAllowlist,
} from '@/server/db/isolation/privileges.allowlist';

// L'elenco consentito (02 NEG-012 e NEG-T05, note (3) e (5) del piano) rispetta le regole dell'accettazione di NEG-012
// per ogni tabella che contiene: il test di integrazione confronta il database con l'elenco, questo controlla che
// l'elenco stesso non conceda ciò che la specifica vieta. Le regole per le tabelle che nasceranno in compiti successivi
// valgono appena la tabella entra nell'elenco. Nota (12)(a): su ogni tabella, app_user e app_worker hanno solo SELECT,
// INSERT, UPDATE e DELETE. NEG-T09, nota (3): shop_secrets ha regole esatte, come shops.

type Allowlist = Readonly<Record<string, TableAllowlist>>;
const ROLES = ['app_user', 'app_worker', 'app_jobs'] as const;
const WRITES = ['INSERT', 'UPDATE', 'DELETE'];
/** I permessi che non riguardano i dati: nessun ruolo di runtime li ha (nota (12)(a)). */
const NON_DATA_PRIVILEGES = ['TRUNCATE', 'TRIGGER', 'REFERENCES', 'MAINTAIN'];
/** Le colonne dei dati del negozio, le sole che app_user modifica (02 §Permessi su shops, NEG-009), in ordine. */
const SHOPS_DATA_COLUMNS = ['address', 'legal_name', 'name', 'pec', 'sdi_code', 'tax_code', 'vat_number'];
/** Le sole colonne di shop_secrets che app_user aggiorna (02 §Segreti per negozio, NEG-T09 nota (3)), in ordine. */
const SHOP_SECRETS_UPDATE_COLUMNS = ['ciphertext', 'rotated_at'];
/** I permessi sui dati per intero, in ordine. */
const SIUD = ['DELETE', 'INSERT', 'SELECT', 'UPDATE'];
/** Le tabelle di Better Auth (03 §Tabelle, tabella dei permessi; twoFactor e passkey arrivano con ACC-T03). */
const BETTER_AUTH_TABLES = ['user', 'session', 'account', 'verification', 'rateLimit', 'twoFactor', 'passkey'];
/** Le sole colonne di "user" che app_worker legge (03 §Tabelle), in ordine. */
const USER_WORKER_COLUMNS = ['email', 'id', 'name'];
/** Le tabelle operative di 08 §Tabelle operative, create in ADM-T07. */
const OPS_TABLES = ['ops_backup_runs', 'ops_host_metrics'];
/** Le sole colonne di exports che app_user inserisce (08 §Esportazione, OPS-T08), in ordine. */
const EXPORTS_INSERT_COLUMNS = ['requested_by', 'shop_id'];
/** Le sole colonne di exports che app_worker aggiorna (08 §Esportazione, OPS-T08), in ordine. */
const EXPORTS_UPDATE_COLUMNS = ['expires_at', 'object_key', 'size_bytes', 'status'];

type ColumnGrants = Readonly<Partial<Record<string, readonly string[]>>>;

/**
 * I permessi per colonna in ordine, sia i nomi dei permessi sia le colonne, senza i permessi con l'elenco vuoto: così
 * il confronto con JSON.stringify non dipende dall'ordine in cui sono scritti (nota (13)(a)).
 */
function sortedColumns(columns: ColumnGrants): Record<string, string[]> {
  return Object.fromEntries(
    Object.entries(columns)
      .filter(([, list]) => (list ?? []).length > 0)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([privilege, list]) => [privilege, [...(list ?? [])].sort()]),
  );
}

/** I permessi di un ruolo su una tabella: quelli sulla tabella e quelli per colonna, come elenchi ordinati. */
function grantsOf(allowlist: Allowlist, table: string, role: (typeof ROLES)[number]) {
  const grants: RoleGrants | undefined = allowlist[table]?.[role];
  const onTable = [...(grants?.table ?? [])].sort();
  const onColumns = sortedColumns(grants?.columns ?? {});
  /** Ogni permesso, sulla tabella o su almeno una colonna. */
  const any = [...new Set([...onTable, ...Object.keys(onColumns)])].sort();
  return { onTable, onColumns, any };
}

/** Le violazioni delle regole di NEG-012 nell'elenco dato. */
function allowlistViolations(allowlist: Allowlist): string[] {
  const violations: string[] = [];
  const has = (table: string) => Object.hasOwn(allowlist, table);
  const exactly = (table: string, role: (typeof ROLES)[number], onTable: string[], onColumns: ColumnGrants = {}) => {
    const actual = grantsOf(allowlist, table, role);
    if (JSON.stringify(actual.onTable) !== JSON.stringify([...onTable].sort())) {
      violations.push(`${table} ${role}: permessi sulla tabella ${actual.onTable.join(', ')}`);
    }
    if (JSON.stringify(actual.onColumns) !== JSON.stringify(sortedColumns(onColumns))) {
      violations.push(`${table} ${role}: permessi per colonna ${JSON.stringify(actual.onColumns)}`);
    }
  };
  const without = (table: string, role: (typeof ROLES)[number], privileges: string[]) => {
    const forbidden = grantsOf(allowlist, table, role).any.filter((privilege) => privileges.includes(privilege));
    if (forbidden.length > 0) violations.push(`${table} ${role}: ha ${forbidden.join(', ')}`);
  };

  for (const table of Object.keys(allowlist)) {
    // app_jobs non ha permessi sulle tabelle di public (00 §6).
    without(table, 'app_jobs', [
      'SELECT',
      'INSERT',
      'UPDATE',
      'DELETE',
      'TRUNCATE',
      'REFERENCES',
      'TRIGGER',
      'MAINTAIN',
    ]);
    // Nota (12)(a): agli altri ruoli di runtime solo permessi sui dati. TRUNCATE non passa dalla RLS, TRIGGER aggancia
    // una funzione alle scritture di ogni negozio, MAINTAIN comprende LOCK TABLE; REFERENCES non serve a nessuna area.
    for (const role of ['app_user', 'app_worker'] as const) {
      without(table, role, NON_DATA_PRIVILEGES);
    }
  }
  for (const table of [
    'platform_admins',
    'admin_enrollment_tokens',
    'platform_config',
    'stripe_events',
    'issued_invoices_archive',
  ]) {
    if (!has(table)) continue;
    exactly(table, 'app_user', []);
    exactly(table, 'app_worker', []);
  }
  // Solo SELECT ai due ruoli; MOD-T01 aggiunge modules (04 MOD-001), che scrive solo src/migrate.ts come proprietario.
  for (const table of ['shop_modules', 'subscriptions', 'modules']) {
    if (!has(table)) continue;
    exactly(table, 'app_user', ['SELECT']);
    exactly(table, 'app_worker', ['SELECT']);
  }
  if (has('audit_log')) {
    exactly('audit_log', 'app_user', ['SELECT', 'INSERT']);
    exactly('audit_log', 'app_worker', ['SELECT', 'INSERT']);
  }
  if (has('shops')) {
    without('shops', 'app_user', ['INSERT', 'DELETE']);
    without('shops', 'app_worker', ['INSERT', 'DELETE']);
    // Nota (11)(b): regole esatte di §Permessi su shops.
    exactly('shops', 'app_user', ['SELECT'], { UPDATE: SHOPS_DATA_COLUMNS });
    exactly('shops', 'app_worker', ['SELECT']);
  }
  if (has('sdi_invoices')) {
    without('sdi_invoices', 'app_user', WRITES);
    for (const role of ROLES) without('sdi_invoices', role, ['DELETE']);
  }
  if (has('shop_secrets')) {
    without('shop_secrets', 'app_worker', WRITES);
    // NEG-T09, nota (3): regole esatte di §Segreti per negozio.
    exactly('shop_secrets', 'app_user', ['SELECT', 'INSERT', 'DELETE'], { UPDATE: SHOP_SECRETS_UPDATE_COLUMNS });
    exactly('shop_secrets', 'app_worker', ['SELECT']);
  }
  if (has('email_suppressions')) {
    exactly('email_suppressions', 'app_user', ['INSERT']);
    exactly('email_suppressions', 'app_worker', ['SELECT']);
  }
  if (has('terms_acceptances')) {
    exactly('terms_acceptances', 'app_user', ['SELECT'], {
      INSERT: ['clauses', 'ip', 'shop_id', 'user_id', 'version'],
    });
    exactly('terms_acceptances', 'app_worker', ['SELECT']);
  }
  for (const table of ['memberships', 'invitations']) {
    if (!has(table)) continue;
    exactly(table, 'app_user', ['SELECT', 'INSERT', 'UPDATE', 'DELETE']);
    exactly(table, 'app_worker', ['SELECT', 'INSERT', 'UPDATE', 'DELETE']);
  }
  // ACC-T01 (03 §Tabelle, tabella dei permessi): le tabelle di Better Auth per intero ad app_user; ad app_worker solo
  // id, name ed email di "user". Le tabelle dei contatori dell'accesso per intero ad app_user; app_worker legge e
  // cancella solo i fallimenti (pulizia di auth.cleanupLoginFailures).
  for (const table of BETTER_AUTH_TABLES) {
    if (!has(table)) continue;
    exactly(table, 'app_user', SIUD);
    if (table === 'user') exactly(table, 'app_worker', [], { SELECT: USER_WORKER_COLUMNS });
    else exactly(table, 'app_worker', []);
  }
  if (has('known_logins')) {
    exactly('known_logins', 'app_user', SIUD);
    exactly('known_logins', 'app_worker', []);
  }
  for (const table of ['login_failures', 'two_factor_failures']) {
    if (!has(table)) continue;
    exactly(table, 'app_user', SIUD);
    exactly(table, 'app_worker', ['SELECT', 'DELETE']);
  }
  // ADM-T07 (08 §Tabelle operative): le tabelle operative si leggono solo da app_user (pagina Sistema); scrive solo il
  // proprietario, con i comandi della CLI.
  for (const table of OPS_TABLES) {
    if (!has(table)) continue;
    exactly(table, 'app_user', ['SELECT']);
    exactly(table, 'app_worker', []);
  }
  // OPS-T08 (08 §Esportazione; 00 §6): app_user legge e inserisce con le sole colonne shop_id e requested_by; app_worker
  // legge e aggiorna le sole colonne di stato; nessun DELETE a nessuno dei due.
  if (has('exports')) {
    exactly('exports', 'app_user', ['SELECT'], { INSERT: EXPORTS_INSERT_COLUMNS });
    exactly('exports', 'app_worker', ['SELECT'], { UPDATE: EXPORTS_UPDATE_COLUMNS });
  }
  return violations;
}

describe('elenco consentito', () => {
  it('NEG-012: l’elenco nasce con tutte le tabelle esistenti a NEG-T05 (shops, platform_config, audit_log, email_suppressions)', () => {
    expect(Object.keys(TABLE_PRIVILEGES)).toEqual(
      expect.arrayContaining(['shops', 'platform_config', 'audit_log', 'email_suppressions']),
    );
  });

  it('NEG-012: l’elenco rispetta le regole dell’accettazione di NEG-012 per ogni tabella che contiene', () => {
    expect(allowlistViolations(TABLE_PRIVILEGES)).toEqual([]);
  });

  it('NEG-012: shops dà SELECT ai due ruoli e UPDATE delle sole colonne dei dati ad app_user, e nient’altro', () => {
    const exact = (role: (typeof ROLES)[number]) => {
      const { onTable, onColumns } = grantsOf(TABLE_PRIVILEGES, 'shops', role);
      return { onTable, onColumns };
    };
    expect(exact('app_user')).toEqual({ onTable: ['SELECT'], onColumns: { UPDATE: SHOPS_DATA_COLUMNS } });
    expect(exact('app_worker')).toEqual({ onTable: ['SELECT'], onColumns: {} });
    expect(exact('app_jobs')).toEqual({ onTable: [], onColumns: {} });
  });

  it('NEG-012: shop_secrets dà ad app_user SELECT, INSERT, DELETE e UPDATE di ciphertext e rotated_at, ad app_worker solo SELECT, e nient’altro (NEG-T09)', () => {
    expect(TABLE_PRIVILEGES).toHaveProperty('shop_secrets');
    const exact = (role: (typeof ROLES)[number]) => {
      const { onTable, onColumns } = grantsOf(TABLE_PRIVILEGES, 'shop_secrets', role);
      return { onTable, onColumns };
    };
    expect(exact('app_user')).toEqual({
      onTable: ['DELETE', 'INSERT', 'SELECT'],
      onColumns: { UPDATE: SHOP_SECRETS_UPDATE_COLUMNS },
    });
    expect(exact('app_worker')).toEqual({ onTable: ['SELECT'], onColumns: {} });
    expect(exact('app_jobs')).toEqual({ onTable: [], onColumns: {} });
  });

  it('NEG-012: le tabelle di ACC-T01 hanno le voci della tabella dei permessi di 03 §Tabelle, e nient’altro', () => {
    const exact = (table: string, role: (typeof ROLES)[number]) => {
      const { onTable, onColumns } = grantsOf(TABLE_PRIVILEGES, table, role);
      return { onTable, onColumns };
    };
    const tables = [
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
    expect(tables.filter((table) => !Object.hasOwn(TABLE_PRIVILEGES, table))).toEqual([]);
    expect(exact('user', 'app_user')).toEqual({ onTable: SIUD, onColumns: {} });
    expect(exact('user', 'app_worker')).toEqual({ onTable: [], onColumns: { SELECT: USER_WORKER_COLUMNS } });
    for (const table of ['session', 'account', 'verification', 'rateLimit', 'known_logins']) {
      expect(exact(table, 'app_user'), table).toEqual({ onTable: SIUD, onColumns: {} });
      expect(exact(table, 'app_worker'), table).toEqual({ onTable: [], onColumns: {} });
    }
    expect(exact('login_failures', 'app_user')).toEqual({ onTable: SIUD, onColumns: {} });
    expect(exact('login_failures', 'app_worker')).toEqual({ onTable: ['DELETE', 'SELECT'], onColumns: {} });
    expect(exact('memberships', 'app_user')).toEqual({ onTable: SIUD, onColumns: {} });
    expect(exact('memberships', 'app_worker')).toEqual({ onTable: SIUD, onColumns: {} });
    expect(exact('platform_admins', 'app_user')).toEqual({ onTable: [], onColumns: {} });
    expect(exact('platform_admins', 'app_worker')).toEqual({ onTable: [], onColumns: {} });
    for (const table of tables) expect(exact(table, 'app_jobs'), table).toEqual({ onTable: [], onColumns: {} });
  });

  it('NEG-012 ADM-009: ops_backup_runs e ops_host_metrics danno solo SELECT ad app_user (08 §Tabelle operative), e nient’altro (ADM-T07)', () => {
    for (const table of OPS_TABLES) {
      expect(TABLE_PRIVILEGES, table).toHaveProperty(table);
      for (const role of ROLES) {
        const { onTable, onColumns } = grantsOf(TABLE_PRIVILEGES, table, role);
        expect({ onTable, onColumns }, `${table} ${role}`).toEqual({
          onTable: role === 'app_user' ? ['SELECT'] : [],
          onColumns: {},
        });
      }
    }
  });

  it('NEG-012 MOD-001: modules dà solo SELECT ad app_user e ad app_worker (04 MOD-001), e nient’altro (MOD-T01)', () => {
    expect(TABLE_PRIVILEGES).toHaveProperty('modules');
    for (const role of ROLES) {
      const { onTable, onColumns } = grantsOf(TABLE_PRIVILEGES, 'modules', role);
      expect({ onTable, onColumns }, role).toEqual({ onTable: role === 'app_jobs' ? [] : ['SELECT'], onColumns: {} });
    }
  });

  it('NEG-012 MOD-009: shop_modules dà solo SELECT ad app_user e ad app_worker, nessuna scrittura (04 §Tabella `shop_modules`, R-DATI-5), e nient’altro (MOD-T02)', () => {
    expect(TABLE_PRIVILEGES).toHaveProperty('shop_modules');
    for (const role of ROLES) {
      const { onTable, onColumns } = grantsOf(TABLE_PRIVILEGES, 'shop_modules', role);
      expect({ onTable, onColumns }, role).toEqual({ onTable: role === 'app_jobs' ? [] : ['SELECT'], onColumns: {} });
    }
  });

  // BIL-T02 (05 §Tabelle; 00 R-DATI-4 e R-DATI-5): le righe di subscriptions le scrivono solo le funzioni di
  // piattaforma (billing_attach_checkout, billing_apply_state); stripe_events si tocca solo con le funzioni.
  it('NEG-012 BIL-002 BIL-006: subscriptions dà solo SELECT ad app_user e ad app_worker, nessuna scrittura, e stripe_events nessun permesso ai ruoli di runtime (BIL-T02)', () => {
    expect(TABLE_PRIVILEGES).toHaveProperty('subscriptions');
    expect(TABLE_PRIVILEGES).toHaveProperty('stripe_events');
    for (const role of ROLES) {
      const subscriptions = grantsOf(TABLE_PRIVILEGES, 'subscriptions', role);
      expect({ onTable: subscriptions.onTable, onColumns: subscriptions.onColumns }, `subscriptions ${role}`).toEqual({
        onTable: role === 'app_jobs' ? [] : ['SELECT'],
        onColumns: {},
      });
      const events = grantsOf(TABLE_PRIVILEGES, 'stripe_events', role);
      expect({ onTable: events.onTable, onColumns: events.onColumns }, `stripe_events ${role}`).toEqual({
        onTable: [],
        onColumns: {},
      });
    }
    expect(TABLE_PRIVILEGES.stripe_events).toEqual({});
  });

  it('NEG-012 OPS-030 OPS-031: exports dà ad app_user SELECT e INSERT delle sole shop_id e requested_by, ad app_worker SELECT e UPDATE delle sole status, object_key, size_bytes ed expires_at, nessun DELETE, e nient’altro (OPS-T08)', () => {
    expect(TABLE_PRIVILEGES).toHaveProperty('exports');
    const exact = (role: (typeof ROLES)[number]) => {
      const { onTable, onColumns } = grantsOf(TABLE_PRIVILEGES, 'exports', role);
      return { onTable, onColumns };
    };
    expect(exact('app_user')).toEqual({ onTable: ['SELECT'], onColumns: { INSERT: EXPORTS_INSERT_COLUMNS } });
    expect(exact('app_worker')).toEqual({ onTable: ['SELECT'], onColumns: { UPDATE: EXPORTS_UPDATE_COLUMNS } });
    expect(exact('app_jobs')).toEqual({ onTable: [], onColumns: {} });
  });

  it('NEG-012 BIL-002: le colonne di stato di shops aggiunte da BIL-T02 (suspended_at, failure_reminder_sent_at) non entrano nell’UPDATE per colonna di app_user', () => {
    const { onColumns } = grantsOf(TABLE_PRIVILEGES, 'shops', 'app_user');
    expect(onColumns.UPDATE ?? []).not.toContain('suspended_at');
    expect(onColumns.UPDATE ?? []).not.toContain('failure_reminder_sent_at');
  });

  it('NEG-012: i permessi per colonna si confrontano senza dipendere dall’ordine dei permessi e delle colonne', () => {
    // Nota (13)(a): due permessi per colonna scritti in ordine diverso danno lo stesso confronto.
    const onColumns = (columns: RoleGrants['columns']) =>
      JSON.stringify(grantsOf({ t: { app_user: { columns } } }, 't', 'app_user').onColumns);
    expect(onColumns({ UPDATE: ['b', 'a'], SELECT: ['c'] })).toBe(onColumns({ SELECT: ['c'], UPDATE: ['a', 'b'] }));
    expect(onColumns({ UPDATE: ['b', 'a'], SELECT: ['c'] })).toBe('{"SELECT":["c"],"UPDATE":["a","b"]}');
  });

  it('NEG-012: le regole segnalano un elenco che concede ciò che la specifica vieta', () => {
    const tampered: Allowlist = {
      ...TABLE_PRIVILEGES,
      audit_log: { app_user: { table: ['SELECT', 'INSERT', 'DELETE'] }, app_worker: { table: ['SELECT', 'INSERT'] } },
      shops: {
        app_user: { table: ['SELECT'], columns: { INSERT: ['name'] } },
        app_worker: { table: ['SELECT'], columns: { UPDATE: ['status'] } },
      },
      platform_config: { app_jobs: { table: ['SELECT'] } },
      // Nota (12)(a): una tabella senza regola esatta, con permessi che non riguardano i dati.
      sdi_invoices: {
        app_user: { table: ['SELECT', 'TRUNCATE'] },
        app_worker: { table: ['SELECT'], columns: { REFERENCES: ['shop_id'] } },
      },
      // NEG-T09, nota (3): UPDATE su ogni colonna per app_user e una cancellazione per app_worker.
      shop_secrets: {
        app_user: { table: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] },
        app_worker: { table: ['SELECT', 'DELETE'] },
      },
      // ACC-T01: "user" intera ad app_worker, e una pulizia dei fallimenti che diventa modifica.
      user: {
        app_user: { table: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] },
        app_worker: { table: ['SELECT'] },
      },
      login_failures: {
        app_user: { table: ['SELECT'] },
        app_worker: { table: ['SELECT', 'DELETE', 'UPDATE'] },
      },
      // MOD-T01: una scrittura di app_worker sul catalogo dei moduli.
      modules: { app_user: { table: ['SELECT'] }, app_worker: { table: ['SELECT', 'UPDATE'] } },
      // MOD-T02: la prenotazione dei promemoria scritta direttamente da app_worker, e un inserimento per colonna di
      // app_user (R-DATI-5: le righe si scrivono solo con le funzioni di piattaforma).
      shop_modules: {
        app_user: { table: ['SELECT'], columns: { INSERT: ['shop_id', 'module_code'] } },
        app_worker: { table: ['SELECT'], columns: { UPDATE: ['trial_reminder_sent_at'] } },
      },
      // ADM-T07: una scrittura di app_user e una lettura di app_worker sulle tabelle operative.
      ops_backup_runs: { app_user: { table: ['SELECT', 'INSERT'] } },
      ops_host_metrics: { app_user: { table: ['SELECT'] }, app_worker: { table: ['SELECT'] } },
      // BIL-T02: l'aggiornamento diretto dell'abbonamento da parte di app_worker e il cliente scritto per colonna da
      // app_user (R-DATI-5), e la lettura diretta degli eventi Stripe.
      subscriptions: {
        app_user: { table: ['SELECT'], columns: { UPDATE: ['stripe_customer_id'] } },
        app_worker: { table: ['SELECT', 'UPDATE'] },
      },
      stripe_events: { app_user: { table: ['INSERT'] }, app_worker: { columns: { SELECT: ['id'] } } },
      // OPS-T08: l'inserimento di ogni colonna per app_user (anche lo stato) e la cancellazione per app_worker.
      exports: {
        app_user: { table: ['SELECT', 'INSERT'] },
        app_worker: { table: ['SELECT', 'DELETE'], columns: { UPDATE: EXPORTS_UPDATE_COLUMNS } },
      },
    };
    expect(allowlistViolations(tampered)).toEqual(
      expect.arrayContaining([
        'audit_log app_user: permessi sulla tabella DELETE, INSERT, SELECT',
        'shops app_user: ha INSERT',
        'shops app_user: permessi per colonna {"INSERT":["name"]}',
        'shops app_worker: permessi per colonna {"UPDATE":["status"]}',
        'platform_config app_jobs: ha SELECT',
        'sdi_invoices app_user: ha TRUNCATE',
        'sdi_invoices app_worker: ha REFERENCES',
        'shop_secrets app_user: permessi sulla tabella DELETE, INSERT, SELECT, UPDATE',
        'shop_secrets app_user: permessi per colonna {}',
        'shop_secrets app_worker: ha DELETE',
        'shop_secrets app_worker: permessi sulla tabella DELETE, SELECT',
        'user app_worker: permessi sulla tabella SELECT',
        'user app_worker: permessi per colonna {}',
        'login_failures app_user: permessi sulla tabella SELECT',
        'login_failures app_worker: permessi sulla tabella DELETE, SELECT, UPDATE',
        'modules app_worker: permessi sulla tabella SELECT, UPDATE',
        'shop_modules app_user: permessi per colonna {"INSERT":["module_code","shop_id"]}',
        'shop_modules app_worker: permessi per colonna {"UPDATE":["trial_reminder_sent_at"]}',
        'ops_backup_runs app_user: permessi sulla tabella INSERT, SELECT',
        'ops_host_metrics app_worker: permessi sulla tabella SELECT',
        'subscriptions app_user: permessi per colonna {"UPDATE":["stripe_customer_id"]}',
        'subscriptions app_worker: permessi sulla tabella SELECT, UPDATE',
        'stripe_events app_user: permessi sulla tabella INSERT',
        'stripe_events app_worker: permessi per colonna {"SELECT":["id"]}',
        'exports app_user: permessi sulla tabella INSERT, SELECT',
        'exports app_user: permessi per colonna {}',
        'exports app_worker: permessi sulla tabella DELETE, SELECT',
      ]),
    );
  });

  it('NEG-012: sugli schemi public dà USAGE ad app_user e app_worker e niente ad app_jobs; pgboss non dà nulla ad app_user e app_worker', () => {
    const sorted = (list: readonly string[] | undefined) => [...(list ?? [])].sort();
    expect(sorted(SCHEMA_PRIVILEGES.public?.app_user)).toEqual(['USAGE']);
    expect(sorted(SCHEMA_PRIVILEGES.public?.app_worker)).toEqual(['USAGE']);
    expect(sorted(SCHEMA_PRIVILEGES.public?.app_jobs)).toEqual([]);
    expect(SCHEMA_PRIVILEGES).toHaveProperty('pgboss');
    expect(sorted(SCHEMA_PRIVILEGES.pgboss?.app_user)).toEqual([]);
    expect(sorted(SCHEMA_PRIVILEGES.pgboss?.app_worker)).toEqual([]);
  });
});
