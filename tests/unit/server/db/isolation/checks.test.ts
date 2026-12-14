import { describe, expect, it, vi } from 'vitest';
import {
  type CatalogClient,
  type OwnedObject,
  type RoleStanding,
  RUNTIME_ROLES,
  type TableGrant,
} from '@/server/db/isolation/catalog';
import { privilegeViolations } from '@/server/db/isolation/checks';

// privilegeViolations di src/server/db/isolation/checks.ts (02 NEG-012 e NEG-T05, note (10)(a) e (11)(a) del piano;
// 05 BIL-T09, decisione 8 e «Scelte fissate dai test»; 00 R-DATI-4) è l'unica chiamata con cui isolation-check
// (collaudo C12, in produzione) controlla NEG-012: oltre ai permessi su tabelle e colonne di public e sugli schemi
// public e pgboss, il suo risultato comprende i permessi di app_user e app_worker sulle tabelle di pgboss, i
// proprietari dei ruoli di runtime (ownershipViolations: nessuno è proprietario, o membro del proprietario, dello
// schema public, dello schema pgboss e delle loro relazioni, tranne app_jobs su pgboss) e le loro appartenenze
// (membershipViolations: nessuno è superuser o membro di un altro ruolo). Il test d'integrazione
// (tests/integration/app/privileges.test.ts) vuole privilegeViolations vuoto sul database vero e prova le parti
// chiamate da sole, ma non può far comparire proprietari, appartenenze e permessi su pgboss nel risultato di
// privilegeViolations: app_owner non ha CREATEROLE, non cede oggetti e non possiede pgboss. Qui la lettura del catalogo
// (catalog.ts) è sostituita con vi.mock da funzioni finte, che rispondono come un catalogo con almeno una violazione
// per ciascuna di queste tre parti: sulle tabelle di pgboss un permesso sulla tabella e uno su una colonna, fra le
// appartenenze anche un ruolo in regola, che non dà righe. Le parti di public le prova il caso che deve fallire del
// test d'integrazione: qui non ci sono schemi da confrontare con l'elenco consentito e c'è solo una tabella di public
// senza voce nell'elenco, perché le violazioni di public vengono prima delle altre e un controllo che si fermasse alle
// prime trovate non riporterebbe quelle che seguono. Il risultato di una sola chiamata le contiene tutte, con le righe
// esatte di ownershipViolations e membershipViolations, che sono quelle vere (privilegeViolations le chiama nello
// stesso modulo), e nessuna riga per app_jobs proprietario dello schema pgboss e delle sue tabelle, l'unico caso
// ammesso: un altro ruolo di runtime su pgboss, o app_jobs su public, restano violazioni. Il test controlla anche le
// letture: il client ricevuto, le tabelle di pgboss chieste per app_user e app_worker, i proprietari di public e pgboss
// e le appartenenze dei tre ruoli di runtime. RUNTIME_ROLES resta quello vero.

type Catalog = typeof import('@/server/db/isolation/catalog');

const catalog = vi.hoisted(() => ({
  tablesOf: vi.fn<Catalog['tablesOf']>(),
  effectiveTableGrants: vi.fn<Catalog['effectiveTableGrants']>(),
  existingSchemas: vi.fn<Catalog['existingSchemas']>(),
  effectiveSchemaGrants: vi.fn<Catalog['effectiveSchemaGrants']>(),
  ownedObjects: vi.fn<Catalog['ownedObjects']>(),
  roleStandings: vi.fn<Catalog['roleStandings']>(),
}));
// vi.mock sale in cima al file, prima degli import: checks.ts, che importa './catalog', riceve le letture finte.
vi.mock('@/server/db/isolation/catalog', async (importOriginal) => ({
  ...(await importOriginal<Catalog>()),
  ...catalog,
}));

/**
 * Il client del proprietario, finto: privilegeViolations lo passa alle letture del catalogo che usa, qui sostituite;
 * una query sul client è una lettura che il test non prevede.
 */
const CLIENT = {
  query: () => {
    throw new Error('lettura del catalogo non prevista dal test');
  },
} as unknown as CatalogClient;

/**
 * I permessi di app_worker e app_user sulle tabelle di pgboss, che non ne danno ai due ruoli: uno sulla tabella e uno
 * su una colonna.
 */
const PGBOSS_GRANTS: TableGrant[] = [
  { table: 'job', role: 'app_worker', privilege: 'SELECT', column: null, grantable: false },
  { table: 'queue', role: 'app_user', privilege: 'UPDATE', column: 'name', grantable: false },
];

/**
 * Gli oggetti di public e pgboss di cui un ruolo di runtime è proprietario, o membro del proprietario (nota (10)(a)).
 */
const OWNED: OwnedObject[] = [
  // app_jobs proprietario dello schema pgboss e delle sue tabelle: l'unico caso ammesso, nessuna riga.
  { schema: 'pgboss', relation: null, role: 'app_jobs', owner: 'app_jobs' },
  { schema: 'pgboss', relation: 'job', role: 'app_jobs', owner: 'app_jobs' },
  // Su pgboss l'eccezione vale solo per app_jobs: app_worker membro del proprietario è una violazione.
  { schema: 'pgboss', relation: 'job', role: 'app_worker', owner: 'app_jobs' },
  { schema: 'public', relation: null, role: 'app_user', owner: 'app_owner' },
  { schema: 'public', relation: 'audit_log', role: 'app_worker', owner: 'app_owner' },
  // Su public l'eccezione non vale nemmeno per app_jobs.
  { schema: 'public', relation: 'shops', role: 'app_jobs', owner: 'app_owner' },
];

/**
 * Le appartenenze dei ruoli di runtime (nota (11)(a)): app_user superuser e membro di un ruolo predefinito; app_jobs in
 * regola, nessuna riga.
 */
const STANDINGS: RoleStanding[] = [
  { role: 'app_jobs', superuser: false, memberOf: [] },
  { role: 'app_user', superuser: true, memberOf: ['pg_read_all_data'] },
];

describe('privilegeViolations: tutto NEG-012 in una chiamata (05 BIL-T09, decisione 8; collaudo C12)', () => {
  it('NEG-012: privilegeViolations comprende, oltre alle violazioni di public, i permessi di app_user e app_worker sulle tabelle di pgboss, i proprietari (tranne app_jobs su pgboss) e le appartenenze dei ruoli di runtime, perché isolation-check chiama solo lei', async () => {
    // Una tabella di public senza voce nell'elenco consentito e nessuno schema da confrontare con l'elenco: quando
    // privilegeViolations arriva alle tabelle di pgboss, una violazione l'ha già trovata.
    catalog.tablesOf.mockResolvedValue(['tabella_senza_voce']);
    catalog.existingSchemas.mockResolvedValue([]);
    catalog.effectiveSchemaGrants.mockResolvedValue([]);
    catalog.effectiveTableGrants.mockImplementation(async (_client, schema) =>
      schema === 'pgboss' ? PGBOSS_GRANTS : [],
    );
    catalog.ownedObjects.mockResolvedValue(OWNED);
    catalog.roleStandings.mockResolvedValue(STANDINGS);

    const violations = await privilegeViolations(CLIENT);

    expect([...violations].sort()).toEqual(
      [
        // Tabelle di public.
        "tabella_senza_voce: tabella senza voce nell'elenco consentito",
        // Tabelle di pgboss: il permesso sulla tabella e quello sulla colonna.
        'pgboss.job app_worker SELECT: permesso in più',
        'pgboss.queue app_user UPDATE (name): permesso in più',
        // Proprietari (ownershipViolations).
        'pgboss.job app_worker: proprietario o membro del proprietario app_jobs',
        'schema public app_user: proprietario o membro del proprietario app_owner',
        'public.audit_log app_worker: proprietario o membro del proprietario app_owner',
        'public.shops app_jobs: proprietario o membro del proprietario app_owner',
        // Appartenenze (membershipViolations): nessuna riga per app_jobs, in regola.
        'ruolo app_user: superuser',
        'ruolo app_user: membro di pg_read_all_data',
      ].sort(),
    );
    // Le letture: il client ricevuto, le tabelle di pgboss per app_user e app_worker, i proprietari di public e
    // pgboss e le appartenenze dei tre ruoli di runtime.
    expect(catalog.effectiveTableGrants).toHaveBeenCalledWith(CLIENT, 'pgboss', ['app_user', 'app_worker']);
    expect(catalog.ownedObjects).toHaveBeenCalledWith(CLIENT, ['public', 'pgboss'], RUNTIME_ROLES);
    expect(catalog.roleStandings).toHaveBeenCalledWith(CLIENT, RUNTIME_ROLES);
  });
});
