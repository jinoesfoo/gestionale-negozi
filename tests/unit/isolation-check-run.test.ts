import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CliIo } from '@/cli/run';
import { runIsolationCheck } from '@/isolation-check';
import type { Outcome, ShopTable } from '@/server/db/isolation/checks';
import type { FixtureShop, FixtureShopOptions, OwnerClient, ShopDataFixture } from '@/server/db/isolation/fixtures';
import { type TestEnv, validCliEnv } from '../fixtures/env';

// Il giro completo di isolation-check con i moduli sostituiti da vi.mock (05 BIL-T09, note del piano, decisioni 7, 8 e
// 9, e note della fase codice; 02 NEG-001, NEG-002, NEG-003, NEG-004 e NEG-012; 00 §4.2; collaudo C12, 09). vi.mock
// vale per tutto il file: per questo questi casi non stanno in tests/unit/isolation-check.test.ts, che prova i
// controlli dell'ambiente con owner-client vero e una spia su Client.prototype.connect. Qui l'ambiente è valido (lo
// stesso di quel file) e sono finti i controlli di checks.ts, createFixtureShop e le fixture di negozio (una sola,
// audit_log), le due connessioni di owner-client.ts, createDbContext e purgeTestShops: nessun database, nessun archivio
// e nessuna chiamata a Stripe. Il pool del proprietario, quello di app_user e il contesto sono sentinelle diverse anche
// per l'uguaglianza profonda dei matcher; createFixtureShop finta dà al negozio isolation-check-a-… l'id ID_A e
// all'altro ID_B. Il percorso vero, con il programma costruito e un database usa e getta, lo prova
// tests/integration/app/isolation-check-dist.test.ts.
// - Con una violazione per controllo, isolation-check esegue i sette controlli, una volta ciascuno. Il catalogo lo
//   legge il pool del proprietario, che scrive anche i due negozi e le loro righe; le istruzioni di app_user passano
//   dal contesto creato sul pool di createIsolationAppConnection (mai su una seconda connessione del proprietario), e
//   il controllo senza contesto riceve lo stesso pool. TRUNCATE e spostamenti girano con il contesto del negozio A in
//   inShopRolledBack, la transazione che si annulla sempre (nota (12)(b) di NEG-T05): il test chiama la funzione che
//   isolation-check passa a truncateAndMoveViolations. Le righe, nell'ordine: i negozi creati, le sette violazioni e il
//   loro numero, appena finiti i controlli e prima della pulizia; poi la pulizia, con l'elenco dei due id (mai «tutti»,
//   decisione 7), e la riga dei negozi cancellati. Esce con 1 e chiude le due connessioni.
// - In due esecuzioni i negozi di prova hanno sottodominio e utente isolation-check-a-<12 cifre esadecimali> e
//   isolation-check-b-…, validi per NEG-001 e diversi ogni volta, con is_test e purge_requested_at.
// - Un errore imprevisto in un controllo ferma quelli successivi, scrive solo il suo codice, lascia girare la pulizia
//   dei due negozi creati ed esce con 1 (risolve, non rifiuta), con le connessioni chiuse.
// - Se la creazione del negozio B fallisce, la pulizia cancella A, già creato, e solo quello; nessun controllo gira.
// - Un errore della pulizia scrive solo il suo codice e il comando da rilanciare (node dist/cli.js
//   admin:purge-test-shops --ids <idA>,<idB>), chiude le connessioni ed esce con 1 anche senza violazioni.
// - Una pulizia che finisce con un codice diverso da 0 (3, negozi saltati; 2, uso sbagliato) non scrive la riga dei
//   negozi cancellati: scrive il comando da rilanciare ed esce con 1 anche senza violazioni.
// - La pulizia gira, e finisce, prima della chiusura delle due connessioni, anche dopo un errore dei controlli.
// - Dell'errore imprevisto, nei controlli e nella pulizia, si scrive `code` se è un testo di lettere, cifre, «_», «.» e
//   «-», da 1 a 64 caratteri; altrimenti `name`, con la stessa regola; altrimenti «senza codice», anche per un testo o
//   null lanciati: mai il messaggio né il valore lanciato. I limiti si provano dalle due parti: un codice di 1 e uno di
//   64 caratteri si scrivono, uno vuoto e uno di 65 no (PRINTABLE_CODE di isolation-check.ts, la stessa regola dei
//   codici di shops.purge, 05 BIL-T09).

type Checks = typeof import('@/server/db/isolation/checks');
type Fixtures = typeof import('@/server/db/isolation/fixtures');
type PurgeCommand = typeof import('@/cli/commands/admin-purge-test-shops');

const checks = vi.hoisted(() => ({
  rlsViolations: vi.fn<Checks['rlsViolations']>(),
  nonTableViolations: vi.fn<Checks['nonTableViolations']>(),
  fixtureViolations: vi.fn<Checks['fixtureViolations']>(),
  contextViolations: vi.fn<Checks['contextViolations']>(),
  shopTables: vi.fn<Checks['shopTables']>(),
  truncateAndMoveViolations: vi.fn<Checks['truncateAndMoveViolations']>(),
  inShopRolledBack: vi.fn<Checks['inShopRolledBack']>(),
  noContextViolations: vi.fn<Checks['noContextViolations']>(),
  privilegeViolations: vi.fn<Checks['privilegeViolations']>(),
}));
const fixtures = vi.hoisted(() => ({
  createFixtureShop: vi.fn<Fixtures['createFixtureShop']>(),
  SHOP_DATA_FIXTURES: { audit_log: vi.fn<ShopDataFixture>() },
}));
const connections = vi.hoisted(() => ({
  createOwnerConnection: vi.fn<(url: string) => unknown>(),
  createIsolationAppConnection: vi.fn<(url: string) => unknown>(),
}));
const createDbContext = vi.hoisted(() => vi.fn<(pool: unknown) => unknown>());
const purgeTestShops = vi.hoisted(() => vi.fn<PurgeCommand['purgeTestShops']>());
// vi.mock sale in cima al file, prima degli import: isolation-check riceve i moduli finti, che sostituiscono per intero
// quelli veri (isolation-check ne importa solo queste funzioni).
vi.mock('@/server/db/isolation/checks', () => checks);
vi.mock('@/server/db/isolation/fixtures', () => fixtures);
vi.mock('@/server/db/owner-client', () => connections);
vi.mock('@/server/db/context', () => ({ createDbContext }));
vi.mock('@/cli/commands/admin-purge-test-shops', () => ({ purgeTestShops }));

const STRIPE_TEST_KEY = 'sk_test_' + 'VALORE-PROVA-BILT09';
const OWNER_URL = 'postgres://app_owner:VALORE-PROVA-PW-OWNER@127.0.0.1:1/app';
const APP_URL = 'postgres://app_user:VALORE-PROVA-PW-APP@127.0.0.1:1/app';

/** L'ambiente valido di isolation-check, come in tests/unit/isolation-check.test.ts (qui nessuno si collega). */
function validEnv(): TestEnv {
  return {
    ...validCliEnv(),
    DATABASE_OWNER_URL: OWNER_URL,
    ISOLATION_APP_DATABASE_URL: APP_URL,
    STRIPE_SECRET_KEY: STRIPE_TEST_KEY,
  };
}

/** Sentinelle diverse anche per l'uguaglianza profonda: il pool del proprietario, quello di app_user e il contesto. */
const OWNER_POOL = { pool: 'proprietario' };
const APP_POOL = { pool: 'app_user' };
const CONTEXT = { context: 'contesto sul pool di app_user' };
/** Le due connessioni finte di owner-client.ts. */
const OWNER = { pool: OWNER_POOL, db: { db: 'drizzle del proprietario' }, close: vi.fn<() => Promise<void>>() };
const APP = { pool: APP_POOL, close: vi.fn<() => Promise<void>>() };
/** Le tabelle di negozio che shopTables finta restituisce. */
const TABLES: ShopTable[] = [
  { table: 'shops', key: 'id' },
  { table: 'audit_log', key: 'shop_id' },
];
const OUTCOME: Outcome = { ok: true, rowCount: 0, rows: [] };

const ID_A = '01937f10-0000-7000-8000-00000000000a';
const ID_B = '01937f10-0000-7000-8000-00000000000b';

/** NEG-001: [a-z0-9-]{3,40}, senza trattino iniziale o finale (02, il vincolo CHECK di shops.subdomain). */
const NEG_001_SUBDOMAIN = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;

const CREATED = `isolation-check: negozi di prova creati: ${ID_A}, ${ID_B}.`;
const PURGED = 'isolation-check: negozi di prova cancellati.';
const NO_VIOLATIONS = 'isolation-check: nessuna violazione.';
/** La riga del comando da rilanciare quando la pulizia dei due negozi non riesce. */
const RERUN =
  'isolation-check: i negozi di prova creati non sono stati cancellati tutti: quando il problema è risolto, lancia ' +
  `node dist/cli.js admin:purge-test-shops --ids ${ID_A},${ID_B}`;
const checksInterrupted = (code: string) =>
  `isolation-check: controlli interrotti da un errore (${code}): il controllo non è riuscito.`;
const cleanupInterrupted = (code: string) => `isolation-check: pulizia interrotta da un errore (${code}).`;

/** Uscite in memoria: `out` ed `err` separate, e `log` con le righe di tutte e due nell'ordine in cui arrivano. */
function memoryIo() {
  const out: string[] = [];
  const err: string[] = [];
  const log: string[] = [];
  const io: CliIo = {
    out: (line) => {
      out.push(line);
      log.push(`out ${line}`);
    },
    err: (line) => {
      err.push(line);
      log.push(`err ${line}`);
    },
  };
  return { io, out, err, log };
}

/** Nessuna riga delle due uscite contiene il testo dato (il messaggio o il valore di un errore imprevisto, 00 §4.2). */
function expectNotWritten(lines: readonly string[], text: string) {
  expect(lines.join('\n')).not.toContain(text);
}

/** I negozi restituiti da createFixtureShop finta, nell'ordine di creazione. */
let fakeShops: FixtureShop[] = [];

/** createFixtureShop finta: il negozio isolation-check-a-… ha l'id ID_A, ogni altro ID_B. */
async function fakeCreateFixtureShop(_owner: OwnerClient, options: FixtureShopOptions): Promise<FixtureShop> {
  const id = options.subdomain.startsWith('isolation-check-a-') ? ID_A : ID_B;
  const shop: FixtureShop = { id, subdomain: options.subdomain, userId: options.userId };
  fakeShops.push(shop);
  return shop;
}

beforeEach(() => {
  // Ogni prova parte dai valori predefiniti: nessun valore di una prova passa alla successiva.
  vi.resetAllMocks();
  fakeShops = [];
  connections.createOwnerConnection.mockReturnValue(OWNER);
  connections.createIsolationAppConnection.mockReturnValue(APP);
  OWNER.close.mockResolvedValue(undefined);
  APP.close.mockResolvedValue(undefined);
  createDbContext.mockReturnValue(CONTEXT);
  fixtures.createFixtureShop.mockImplementation(fakeCreateFixtureShop);
  fixtures.SHOP_DATA_FIXTURES.audit_log.mockResolvedValue(undefined);
  checks.rlsViolations.mockResolvedValue([]);
  checks.nonTableViolations.mockResolvedValue([]);
  checks.fixtureViolations.mockResolvedValue([]);
  checks.contextViolations.mockResolvedValue([]);
  checks.shopTables.mockResolvedValue(TABLES);
  checks.truncateAndMoveViolations.mockResolvedValue([]);
  checks.inShopRolledBack.mockResolvedValue(OUTCOME);
  checks.noContextViolations.mockResolvedValue([]);
  checks.privilegeViolations.mockResolvedValue([]);
  purgeTestShops.mockResolvedValue(0);
});

describe('isolation-check: controlli e pulizia con i moduli sostituiti (05 BIL-T09, decisioni 7, 8 e 9)', () => {
  it('NEG-002 NEG-003 NEG-004 NEG-012: isolation-check esegue tutti i controlli, con il pool del proprietario per il catalogo e quello di createIsolationAppConnection per app_user, TRUNCATE e spostamenti con il contesto di A in una transazione annullata, e scrive le violazioni e il loro numero prima della pulizia', async () => {
    const { io, log } = memoryIo();
    checks.rlsViolations.mockResolvedValue(['v-rls']);
    checks.nonTableViolations.mockResolvedValue(['v-viste']);
    checks.fixtureViolations.mockResolvedValue(['v-fixture']);
    checks.contextViolations.mockResolvedValue(['v-contesto']);
    checks.truncateAndMoveViolations.mockResolvedValue(['v-truncate']);
    checks.noContextViolations.mockResolvedValue(['v-senza-contesto']);
    checks.privilegeViolations.mockResolvedValue(['v-permessi']);
    // La pulizia segna nel registro delle uscite quando gira.
    purgeTestShops.mockImplementation(async () => {
      log.push('pulizia');
      return 0;
    });

    expect(await runIsolationCheck(validEnv(), io)).toBe(1);

    // Le due connessioni, ciascuna dal suo indirizzo e con la sua funzione; il contesto sul pool di app_user.
    expect(connections.createOwnerConnection).toHaveBeenCalledExactlyOnceWith(OWNER_URL);
    expect(connections.createIsolationAppConnection).toHaveBeenCalledExactlyOnceWith(APP_URL);
    expect(createDbContext).toHaveBeenCalledExactlyOnceWith(APP_POOL);

    // I due negozi e le loro righe li scrive il pool del proprietario.
    expect(fakeShops.map((shop) => shop.id)).toEqual([ID_A, ID_B]);
    const [shopA, shopB] = fakeShops;
    expect(fixtures.createFixtureShop.mock.calls.map(([owner]) => owner)).toEqual([OWNER_POOL, OWNER_POOL]);
    expect(fixtures.SHOP_DATA_FIXTURES.audit_log.mock.calls).toEqual([
      [OWNER_POOL, shopA],
      [OWNER_POOL, shopB],
    ]);

    // I sette controlli, una volta ciascuno: il catalogo con il pool del proprietario, le istruzioni di app_user con il
    // contesto, e il controllo senza contesto sul pool di app_user.
    for (const catalogOnly of [
      checks.rlsViolations,
      checks.nonTableViolations,
      checks.fixtureViolations,
      checks.privilegeViolations,
      checks.shopTables,
    ]) {
      expect(catalogOnly).toHaveBeenCalledExactlyOnceWith(OWNER_POOL);
    }
    expect(checks.contextViolations).toHaveBeenCalledExactlyOnceWith(OWNER_POOL, CONTEXT, { shopA, shopB });
    expect(checks.truncateAndMoveViolations).toHaveBeenCalledExactlyOnceWith(
      OWNER_POOL,
      TABLES,
      { shopA, shopB },
      expect.any(Function),
    );
    expect(checks.noContextViolations).toHaveBeenCalledExactlyOnceWith(OWNER_POOL, CONTEXT, APP_POOL, shopA);

    // TRUNCATE e spostamenti: la funzione passata a truncateAndMoveViolations esegue l'istruzione con il contesto del
    // negozio A in inShopRolledBack, la transazione che si annulla sempre, e ne restituisce l'esito.
    expect(checks.inShopRolledBack, 'nessuna istruzione fuori dalla funzione dei controlli').not.toHaveBeenCalled();
    const run = checks.truncateAndMoveViolations.mock.calls[0]![3];
    const statement = sql`TRUNCATE public.shops`;
    const outcome: Outcome = { ok: true, rowCount: 3, rows: [] };
    checks.inShopRolledBack.mockResolvedValueOnce(outcome);
    expect(await run(statement)).toBe(outcome);
    expect(checks.inShopRolledBack).toHaveBeenCalledExactlyOnceWith(CONTEXT, shopA, statement);
    // La funzione non crea un contesto suo (per esempio sul pool del proprietario): createDbContext finta restituisce
    // CONTEXT per qualunque pool, quindi lo prova il numero delle chiamate, contate anche dopo la funzione.
    expect(createDbContext).toHaveBeenCalledExactlyOnceWith(APP_POOL);

    // Le righe: i negozi creati, le sette violazioni (in qualunque ordine) e il loro numero, poi la pulizia.
    const violations = ['v-rls', 'v-viste', 'v-fixture', 'v-contesto', 'v-truncate', 'v-senza-contesto', 'v-permessi'];
    expect(log[0]).toBe(`out ${CREATED}`);
    expect(log.slice(1, 8).toSorted()).toEqual(
      violations.map((violation) => `err isolation-check: ${violation}`).toSorted(),
    );
    expect(log.slice(8)).toEqual(['err isolation-check: 7 violazioni.', 'pulizia', `out ${PURGED}`]);

    // La pulizia con la connessione del proprietario e l'elenco dei due id, mai «tutti»; poi le connessioni chiuse.
    expect(purgeTestShops).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ owner: OWNER }), [ID_A, ID_B]);
    expect(OWNER.close).toHaveBeenCalledOnce();
    expect(APP.close).toHaveBeenCalledOnce();
  });

  it('NEG-001 BIL-013: i negozi di prova hanno sottodominio e utente casuali, isolation-check-a- e -b- con 12 cifre esadecimali, diversi a ogni esecuzione, con is_test e purge_requested_at', async () => {
    for (const run of [1, 2]) {
      const { io } = memoryIo();
      expect(await runIsolationCheck(validEnv(), io), `esecuzione ${run}`).toBe(0);
    }

    const options = fixtures.createFixtureShop.mock.calls.map(([, shopOptions]) => shopOptions);
    expect(options).toHaveLength(4);
    options.forEach((shopOptions, index) => {
      // In ogni esecuzione prima A, poi B.
      const label = index % 2 === 0 ? 'a' : 'b';
      const random = new RegExp(`^isolation-check-${label}-[0-9a-f]{12}$`);
      expect(shopOptions, `negozio ${index}`).toMatchObject({ isTest: true, purgeRequested: true });
      expect(shopOptions.subdomain, `negozio ${index}`).toMatch(random);
      expect(shopOptions.subdomain, `negozio ${index}`).toMatch(NEG_001_SUBDOMAIN);
      expect(shopOptions.userId, `negozio ${index}`).toMatch(random);
    });
    expect(new Set(options.map((shopOptions) => shopOptions.subdomain)).size).toBe(4);
    expect(new Set(options.map((shopOptions) => shopOptions.userId)).size).toBe(4);
  });

  it('BIL-013 00§4.2: un errore imprevisto durante i controlli li ferma, scrive solo il suo codice, lascia girare la pulizia dei due negozi creati ed esce con 1', async () => {
    checks.contextViolations.mockRejectedValue(
      Object.assign(new Error('VALORE-PROVA-MESSAGGIO-CONTROLLI'), { code: '42P01' }),
    );
    const { io, out, err } = memoryIo();

    // resolves: il test fallisce se runIsolationCheck rifiuta.
    await expect(runIsolationCheck(validEnv(), io)).resolves.toBe(1);

    expect(err).toEqual([checksInterrupted('42P01')]);
    for (const later of [
      checks.shopTables,
      checks.truncateAndMoveViolations,
      checks.noContextViolations,
      checks.privilegeViolations,
    ]) {
      expect(later).not.toHaveBeenCalled();
    }
    expect(purgeTestShops).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ owner: OWNER }), [ID_A, ID_B]);
    expect(out).toEqual([CREATED, PURGED]);
    expectNotWritten([...out, ...err], 'VALORE-PROVA-MESSAGGIO-CONTROLLI');
    expect(OWNER.close).toHaveBeenCalledOnce();
    expect(APP.close).toHaveBeenCalledOnce();
  });

  it('BIL-013: se la creazione del negozio B fallisce, la pulizia cancella il negozio A già creato, e solo quello', async () => {
    fixtures.createFixtureShop.mockImplementation(async (owner, shopOptions) => {
      if (shopOptions.subdomain.startsWith('isolation-check-b-')) {
        throw Object.assign(new Error('VALORE-PROVA-MESSAGGIO-B'), { code: '23505' });
      }
      return fakeCreateFixtureShop(owner, shopOptions);
    });
    const { io, out, err } = memoryIo();

    await expect(runIsolationCheck(validEnv(), io)).resolves.toBe(1);

    expect(fixtures.createFixtureShop).toHaveBeenCalledTimes(2);
    expect(purgeTestShops).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ owner: OWNER }), [ID_A]);
    for (const notRun of [...Object.values(checks), fixtures.SHOP_DATA_FIXTURES.audit_log, createDbContext]) {
      expect(notRun).not.toHaveBeenCalled();
    }
    expect(err).toEqual([checksInterrupted('23505')]);
    // Senza la riga dei negozi creati: B non c'è.
    expect(out).toEqual([PURGED]);
    expectNotWritten([...out, ...err], 'VALORE-PROVA-MESSAGGIO-B');
    expect(OWNER.close).toHaveBeenCalledOnce();
    expect(APP.close).toHaveBeenCalledOnce();
  });

  it('BIL-013 00§4.2: se la pulizia si interrompe con un errore scrive solo il codice e il comando da rilanciare con --ids, chiude le connessioni ed esce con 1 anche senza violazioni', async () => {
    purgeTestShops.mockRejectedValue(
      Object.assign(new Error('VALORE-PROVA-MESSAGGIO-PULIZIA'), { code: 'ECONNRESET' }),
    );
    const { io, out, err } = memoryIo();

    await expect(runIsolationCheck(validEnv(), io)).resolves.toBe(1);

    expect(out).toEqual([CREATED, NO_VIOLATIONS]);
    expect(err).toEqual([cleanupInterrupted('ECONNRESET'), RERUN]);
    expect(purgeTestShops).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ owner: OWNER }), [ID_A, ID_B]);
    expectNotWritten([...out, ...err], 'VALORE-PROVA-MESSAGGIO-PULIZIA');
    expect(OWNER.close).toHaveBeenCalledOnce();
    expect(APP.close).toHaveBeenCalledOnce();
  });

  it.each([
    [3, 'negozi saltati'],
    [2, 'uso sbagliato'],
  ])(
    'BIL-013: se la pulizia finisce con il codice %s (%s) isolation-check non scrive la riga dei negozi cancellati, scrive il comando da rilanciare con --ids ed esce con 1 anche senza violazioni',
    async (code) => {
      purgeTestShops.mockResolvedValue(code);
      const { io, out, err } = memoryIo();

      await expect(runIsolationCheck(validEnv(), io)).resolves.toBe(1);

      expect(out).toEqual([CREATED, NO_VIOLATIONS]);
      expect(err).toEqual([RERUN]);
      expect(purgeTestShops).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ owner: OWNER }), [ID_A, ID_B]);
      expect(OWNER.close).toHaveBeenCalledOnce();
      expect(APP.close).toHaveBeenCalledOnce();
    },
  );

  it.each([
    ['senza violazioni', 0],
    ['dopo un errore imprevisto dei controlli', 1],
  ])(
    'BIL-013: la pulizia gira, e finisce, prima della chiusura delle due connessioni (%s)',
    async (_label, exitCode) => {
      if (exitCode === 1) checks.contextViolations.mockRejectedValue(Object.assign(new Error('x'), { code: '42P01' }));
      const events: string[] = [];
      // La pulizia finisce solo dopo un giro di timer: «pulizia finita» precede le chiusure solo se è stata aspettata.
      purgeTestShops.mockImplementation(async () => {
        events.push('pulizia');
        await new Promise((resolve) => setTimeout(resolve, 0));
        events.push('pulizia finita');
        return 0;
      });
      OWNER.close.mockImplementation(async () => {
        events.push('chiusura del proprietario');
      });
      APP.close.mockImplementation(async () => {
        events.push('chiusura di app_user');
      });
      const { io } = memoryIo();

      await expect(runIsolationCheck(validEnv(), io)).resolves.toBe(exitCode);

      expect(events.slice(0, 2)).toEqual(['pulizia', 'pulizia finita']);
      // L'ordine fra le due chiusure non è fissato dalla specifica.
      expect(events.slice(2).toSorted()).toEqual(['chiusura del proprietario', 'chiusura di app_user'].toSorted());
    },
  );
});

interface UnexpectedErrorCase {
  label: string;
  /** Dove si interrompe: in un controllo (contextViolations) o nella pulizia (purgeTestShops). */
  step: 'controlli' | 'pulizia';
  /** Il valore con cui la funzione finta rifiuta. */
  error: unknown;
  /** Le righe attese sullo standard error. */
  err: readonly string[];
}

/** Un codice di 64 caratteri fatto di lettere, cifre, «_», «.» e «-». */
const LONGEST_CODE = 'Err_1.2-'.padEnd(64, 'x');

const UNEXPECTED_ERRORS: readonly UnexpectedErrorCase[] = [
  {
    label: 'code con spazi, name stampabile: il nome',
    step: 'controlli',
    error: Object.assign(new Error('VALORE-PROVA'), { code: 'codice con spazi VALORE-PROVA', name: 'TypeError' }),
    err: [checksInterrupted('TypeError')],
  },
  {
    label: 'code di 64 caratteri con lettere, cifre, «_», «.» e «-»: il codice',
    step: 'controlli',
    error: Object.assign(new Error('VALORE-PROVA'), { code: LONGEST_CODE }),
    err: [checksInterrupted(LONGEST_CODE)],
  },
  {
    label: 'code di 65 caratteri, name con spazi: senza codice',
    step: 'controlli',
    error: Object.assign(new Error('VALORE-PROVA'), { code: 'a'.repeat(65), name: 'nome con spazi' }),
    err: [checksInterrupted('senza codice')],
  },
  {
    label: 'code vuoto, name stampabile: il nome',
    step: 'controlli',
    error: Object.assign(new Error('VALORE-PROVA'), { code: '', name: 'TypeError' }),
    err: [checksInterrupted('TypeError')],
  },
  {
    label: 'code di un carattere: il codice',
    step: 'controlli',
    error: Object.assign(new Error('VALORE-PROVA'), { code: 'X' }),
    err: [checksInterrupted('X')],
  },
  {
    label: 'un testo lanciato: senza codice',
    step: 'controlli',
    error: 'VALORE-PROVA-TESTO',
    err: [checksInterrupted('senza codice')],
  },
  {
    label: 'null lanciato: senza codice',
    step: 'controlli',
    error: null,
    err: [checksInterrupted('senza codice')],
  },
  {
    label: 'nella pulizia, code e name con spazi: senza codice',
    step: 'pulizia',
    error: Object.assign(new Error('VALORE-PROVA'), { code: 'codice con spazi', name: 'nome con spazi' }),
    err: [cleanupInterrupted('senza codice'), RERUN],
  },
];

describe('isolation-check: il codice degli errori imprevisti (05 BIL-T09; 00 §4.2)', () => {
  it.each(UNEXPECTED_ERRORS)(
    '00§4.2: dell’errore imprevisto isolation-check scrive il codice o il nome solo se sono fatti di lettere, cifre, «_», «.» e «-», da 1 a 64 caratteri, altrimenti «senza codice» ($label)',
    async ({ step, error, err: expectedErr }) => {
      if (step === 'controlli') checks.contextViolations.mockRejectedValue(error);
      else purgeTestShops.mockRejectedValue(error);
      const { io, out, err } = memoryIo();

      await expect(runIsolationCheck(validEnv(), io)).resolves.toBe(1);

      expect(err).toEqual(expectedErr);
      expectNotWritten([...out, ...err], 'VALORE-PROVA');
    },
  );
});
