// Elenco consentito dei permessi dei ruoli di runtime (02 NEG-012 e NEG-T05, note (3)–(5) del piano; 00 R-DATI-4).
// Il test dei permessi (tests/integration/app/privileges.test.ts) e isolation-check (BIL-T09) confrontano con questo
// elenco i permessi effettivi letti dal catalogo: per ogni tabella dello schema public che esiste il confronto è esatto,
// sulla tabella e per colonna, per ciascuno dei tre ruoli; una tabella esistente senza voce fa fallire, una voce per una
// tabella non ancora creata è ammessa. Un ruolo assente dalla voce non ha permessi. Ogni compito che crea una tabella, o
// ne cambia i permessi con una migrazione, aggiorna la sua voce; tests/unit/server/db/isolation/allowlist.test.ts
// controlla che l'elenco non conceda ciò che NEG-012 vieta.

/** I ruoli di runtime (00 §6): il proprietario delle tabelle non compare, perché ha comunque ogni permesso. */
export type RuntimeRole = 'app_user' | 'app_worker' | 'app_jobs';

/** I permessi su una tabella (PostgreSQL 18). */
export type TablePrivilege =
  'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE' | 'TRUNCATE' | 'REFERENCES' | 'TRIGGER' | 'MAINTAIN';

/** I permessi che si concedono su una singola colonna. */
export type ColumnPrivilege = 'SELECT' | 'INSERT' | 'UPDATE' | 'REFERENCES';

/** I permessi su uno schema. */
export type SchemaPrivilege = 'USAGE' | 'CREATE';

/** I permessi di un ruolo su una tabella: quelli sulla tabella intera e quelli per colonna (permesso → colonne). */
export interface RoleGrants {
  readonly table?: readonly TablePrivilege[];
  readonly columns?: Readonly<Partial<Record<ColumnPrivilege, readonly string[]>>>;
}

/** La voce di una tabella: i permessi per ruolo. */
export type TableAllowlist = Readonly<Partial<Record<RuntimeRole, RoleGrants>>>;

/** Le tabelle dello schema public, per nome senza schema. */
export const TABLE_PRIVILEGES: Readonly<Record<string, TableAllowlist>> = {
  // Migrazione 0005: l'elenco dei negozi si legge; app_user modifica solo i dati del negozio, il resto passa dalle
  // funzioni di piattaforma (02 §Permessi su shops).
  shops: {
    app_user: {
      table: ['SELECT'],
      columns: { UPDATE: ['name', 'legal_name', 'vat_number', 'tax_code', 'sdi_code', 'pec', 'address'] },
    },
    app_worker: { table: ['SELECT'] },
  },
  // Migrazione 0005: si legge solo con platform_config_get().
  platform_config: {},
  // Migrazione 0003: il registro si legge e si scrive, non si modifica né si cancella.
  audit_log: {
    app_user: { table: ['SELECT', 'INSERT'] },
    app_worker: { table: ['SELECT', 'INSERT'] },
  },
  // Migrazione 0003: l'applicazione aggiunge gli indirizzi da non contattare, il worker li legge.
  email_suppressions: {
    app_user: { table: ['INSERT'] },
    app_worker: { table: ['SELECT'] },
  },
  // Migrazione 0008 (02 §Segreti per negozio, NEG-T09): app_user legge, inserisce e cancella i segreti e aggiorna solo
  // il testo cifrato e la data della rotazione; app_worker li legge soltanto.
  shop_secrets: {
    app_user: { table: ['SELECT', 'INSERT', 'DELETE'], columns: { UPDATE: ['ciphertext', 'rotated_at'] } },
    app_worker: { table: ['SELECT'] },
  },
  // Migrazione 0010 (03 §Tabelle, ACC-T01): le tabelle di Better Auth per intero ad app_user; ad app_worker solo id,
  // name ed email di "user".
  user: {
    app_user: { table: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] },
    app_worker: { columns: { SELECT: ['id', 'name', 'email'] } },
  },
  session: { app_user: { table: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] } },
  account: { app_user: { table: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] } },
  verification: { app_user: { table: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] } },
  rateLimit: { app_user: { table: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] } },
  // Migrazione 0012 (03 §Tabelle, ACC-T03): le tabelle dei plugin twoFactor e passkey per intero ad app_user; nessun
  // permesso ad app_worker.
  twoFactor: { app_user: { table: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] } },
  passkey: { app_user: { table: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] } },
  // Migrazione 0010: le membership a entrambi i ruoli, con RLS (02 §Tabelle).
  memberships: {
    app_user: { table: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] },
    app_worker: { table: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] },
  },
  // Migrazione 0010: si legge solo con is_platform_admin.
  platform_admins: {},
  // Migrazione 0021 (ADM-T01): scrive solo il proprietario; app_user consuma un link con admin_enrollment_claim.
  admin_enrollment_tokens: {},
  // Migrazione 0025 (04 MOD-001, MOD-T01): il catalogo dei moduli si legge e basta; lo scrive src/migrate.ts come
  // proprietario.
  modules: { app_user: { table: ['SELECT'] }, app_worker: { table: ['SELECT'] } },
  // Migrazione 0027 (04 §Tabella `shop_modules`, MOD-009, MOD-T02; 00 R-DATI-5): i moduli dei negozi si leggono e
  // basta; le righe le scrivono solo le funzioni di piattaforma.
  shop_modules: { app_user: { table: ['SELECT'] }, app_worker: { table: ['SELECT'] } },
  // Migrazione 0030 (05 §Tabelle, BIL-T02; 00 R-DATI-4 e R-DATI-5): l'abbonamento del negozio si legge e basta; le
  // righe le scrivono solo billing_attach_checkout e billing_apply_state.
  subscriptions: { app_user: { table: ['SELECT'] }, app_worker: { table: ['SELECT'] } },
  // Migrazione 0030: gli eventi Stripe si toccano solo con le funzioni di piattaforma (stripe_event_record e quelle di
  // BIL-T05).
  stripe_events: {},
  // Migrazione 0038 (05 §Tabelle e BIL-016, BIL-T11; 00 R-DATI-9): la fattura elettronica del negozio. app_user legge;
  // app_worker legge, inserisce (importo e bollo già nell'INSERT) e aggiorna solo le colonne di stato tecnico; nessun
  // DELETE. L'archivio delle fatture dei negozi cancellati e il contatore dei numeri: nessun permesso (li scrivono
  // purge_shop e sdi_document_number_next; l'archivio si legge con admin_list_archived_invoices).
  sdi_invoices: {
    app_user: { table: ['SELECT'] },
    // files_saved_at dalla migrazione 0039 (piano rivisto di BIL-T11, R4 e R5).
    app_worker: {
      table: ['SELECT', 'INSERT'],
      columns: { UPDATE: ['provider_id', 'status', 'issued_at', 'error', 'files_saved_at'] },
    },
  },
  issued_invoices_archive: {},
  // Migrazione 0043 (08 §Esportazione, OPS-T08): app_user legge e inserisce le sole shop_id e requested_by (la riga
  // nasce queued); app_worker legge e aggiorna stato, chiave, dimensione e scadenza; nessun DELETE.
  exports: {
    app_user: { table: ['SELECT'], columns: { INSERT: ['shop_id', 'requested_by'] } },
    app_worker: { table: ['SELECT'], columns: { UPDATE: ['status', 'object_key', 'size_bytes', 'expires_at'] } },
  },
  sdi_document_counters: {},
  // Migrazione 0023 (08 §Tabelle operative, ADM-T07): scrivono solo i comandi della CLI con le credenziali del
  // proprietario; app_user legge per la pagina Sistema.
  ops_backup_runs: { app_user: { table: ['SELECT'] } },
  ops_host_metrics: { app_user: { table: ['SELECT'] } },
  // Migrazione 0010: i contatori dell'accesso; app_worker legge e cancella solo i fallimenti.
  known_logins: { app_user: { table: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] } },
  login_failures: {
    app_user: { table: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] },
    app_worker: { table: ['SELECT', 'DELETE'] },
  },
  // Migrazione 0019 (03 §Plugin `invites`, ACC-T06): gli inviti a entrambi i ruoli, con RLS, come memberships.
  invitations: {
    app_user: { table: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] },
    app_worker: { table: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] },
  },
  // Migrazione 0019 (08 OPS-048, ACC-T06): app_user legge e inserisce con le sole colonne del permesso (id e accepted_at
  // dai DEFAULT), non aggiorna né cancella; app_worker legge.
  terms_acceptances: {
    app_user: { table: ['SELECT'], columns: { INSERT: ['shop_id', 'user_id', 'version', 'clauses', 'ip'] } },
    app_worker: { table: ['SELECT'] },
  },
  // Migrazione 0015 (03 §Tabelle, ACC-T04): il contatore dei fallimenti del secondo fattore per intero ad app_user;
  // app_worker legge e cancella le righe vecchie (pulizia di auth.cleanupLoginFailures).
  two_factor_failures: {
    app_user: { table: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] },
    app_worker: { table: ['SELECT', 'DELETE'] },
  },
};

/** Gli schemi controllati: public dà solo USAGE ai due ruoli; pgboss (di app_jobs) non dà nulla ai ruoli di public. */
export const SCHEMA_PRIVILEGES: Readonly<
  Record<string, Readonly<Partial<Record<RuntimeRole, readonly SchemaPrivilege[]>>>>
> = {
  public: { app_user: ['USAGE'], app_worker: ['USAGE'] },
  pgboss: {},
};
