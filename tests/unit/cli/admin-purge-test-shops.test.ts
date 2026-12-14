import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  command,
  createAdminPurgeTestShopsCommand,
  parsePurgeArgs,
  purgeTestShops,
  type PurgeStripe,
  type PurgeTestShopsContext,
  type SubscriptionRead,
  type TestSubscriptionVerdict,
  testSubscriptionVerdict,
} from '@/cli/commands/admin-purge-test-shops';
import { type CliCommand, type CliIo, notYetAvailable, runCli } from '@/cli/run';
import { createOwnerConnection, type OwnerConnection } from '@/server/db/owner-client';
import { validCliEnv } from '../../fixtures/env';

// La connessione del proprietario si sostituisce con una funzione che lancia: un uso sbagliato del comando, o una
// chiave Stripe non valida, non deve aprirla (il progetto unit non raggiunge il database), e se la aprisse l'errore
// farebbe uscire il comando con 1, non con 2. Solo i casi sulla chiusura della connessione le fanno restituire, per
// una sola apertura, una connessione finta (fakeOwnerConnection, in fondo al file).
vi.mock('@/server/db/owner-client', () => ({
  createOwnerConnection: vi.fn(() => {
    throw new Error('Connessione del proprietario aperta da admin:purge-test-shops nei test unitari.');
  }),
}));

// Il comando admin:purge-test-shops [--ids <id,…>] senza database (05, riga di BIL-T09 e note del piano, decisioni 5, 6
// e 7; BIL-013). Le cancellazioni vere, con il database e l'emulatore S3, le provano
// tests/integration/app/purge-test-shops.test.ts e, contro la sandbox Stripe, purge-test-shops-stripe.test.ts. Qui:
// - parsePurgeArgs (decisione 7): senza argomenti { ok: true, ids: 'all' }; `--ids <id,…>` e `--ids=<id,…>` danno gli
//   id portati in minuscolo, senza ripetizioni, nell'ordine dato; { ok: false } per --ids senza valore, un valore
//   vuoto, di sole virgole, con un elemento vuoto o con un elemento che non è un uuid, un'opzione sconosciuta, un
//   argomento in più e --ids ripetuto. Vale solo l'uuid intero: anche un uuid con un carattere in più in coda o in
//   testa, o preceduto da uno spazio, è un uso sbagliato;
// - testSubscriptionVerdict (decisione 6, funzione pura provata con una tabella di casi, 00 §5): canceled e
//   incomplete_expired = niente da annullare; resource_missing = negozio saltato con il suggerimento di
//   billing:reset-customer; un altro errore di Stripe = saltato; ogni altro stato = da annullare alla prima lettura,
//   saltato alla rilettura dopo un annullamento fallito;
// - purgeTestShops, la funzione esportata che usa anche isolation-check, con un contesto-trappola (database, client
//   Stripe e cancellazione dei file registrano ogni uso e lanciano): un elenco vuoto dà l'uscita 2 con una riga che
//   dice «vuoto»; un elenco con un id che non è un uuid (accanto a un uuid valido, con un carattere in più in testa o
//   con uno spazio in coda) dà l'uscita 2 con una riga che dice «uuid» e «non ho toccato nulla» (05, nota della fase
//   codice); in tutti e due i casi senza toccare database, Stripe e file. Prima di leggere i negozi porta gli id in
//   minuscolo e toglie le ripetizioni: con lo stesso id in maiuscolo e in minuscolo, più un secondo id, e una lettura
//   finta che non trova nulla, una sola lettura con i due id in minuscolo, una sola riga «negozio inesistente» per id,
//   nessuna con l'id in maiuscolo, il riepilogo «0 cancellati, 2 saltati.» e l'uscita 3, senza altri usi del database,
//   di Stripe e dei file;
// - il comando eseguito con runCli e l'ambiente valido del CLI: con un uso sbagliato, oppure con STRIPE_SECRET_KEY
//   mancante, segnaposto, reale (non sk_test_) o con CAMBIA, esce con 2 prima di aprire la connessione del
//   proprietario, senza creare il client Stripe e senza cancellare file; l'errore sulla chiave nomina la variabile, mai
//   il valore. Con argomenti e chiave validi il comando apre la connessione (qui finta, che fallisce: uscita 1 da
//   runCli): è la prova che i casi precedenti si fermano davvero prima;
// - la chiusura della connessione del proprietario (chi la apre la chiude, anche dopo un errore: owner-client.ts), con
//   una connessione finta che registra la lettura dei negozi e la chiusura, e una chiusura che finisce solo dopo un
//   giro di timer: il comando la chiude una volta, dopo la lettura, e ne aspetta la fine prima di restituire il codice,
//   sia quando finisce con un negozio inesistente (uscita 3) sia dopo un errore imprevisto della lettura (uscita 1 da
//   runCli). Una chiusura che fallisce non cambia l'esito: l'uscita 3 resta 3, senza l'errore della chiusura, e dopo
//   l'errore della lettura runCli riporta quello, non l'errore della chiusura.

const NAME = 'admin:purge-test-shops';
const TEST_KEY = 'sk_test_' + 'VALORE-PROVA-BILT09';
const LIVE_KEY = 'sk_live_' + 'VALORE-PROVA-BILT09';
const A = randomUUID();
const B = randomUUID();
const C = randomUUID();
/** Un id fisso con lettere esadecimali: in maiuscolo è di sicuro diverso (uno casuale può essere di sole cifre). */
const D = 'd0e1f2a3-b4c5-4d6e-8f90-a1b2c3d4e5f6';
/**
 * Un secondo id fisso, dopo D in ordine alfabetico: l'ordine dato e quello per id coincidono, così l'esito del test non
 * dipende dal caso (con un id casuale, un comando che ordinasse gli id passerebbe o no a seconda dell'id estratto).
 */
const E = 'e5f6a7b8-c9d0-4e1f-9a2b-3c4d5e6f7a8b';

afterEach(() => {
  vi.mocked(createOwnerConnection).mockClear();
});

/** Uscite in memoria del CLI. */
function memoryIo() {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = { out: (line) => out.push(line), err: (line) => err.push(line) };
  return { io, out: () => out.join('\n'), err: () => err.join('\n') };
}

describe('argomenti di admin:purge-test-shops (decisione 7 del piano di BIL-T09)', () => {
  it('BIL-013: senza argomenti il comando sceglie tutti i negozi di prova', () => {
    expect(parsePurgeArgs([])).toEqual({ ok: true, ids: 'all' });
  });

  it.each([
    ['un id', ['--ids', A], [A]],
    ['due id', ['--ids', `${A},${B}`], [A, B]],
    ['la forma --ids=<id,…>', [`--ids=${A},${B}`], [A, B]],
    ['id in maiuscolo', ['--ids', `${A.toUpperCase()},${B.toUpperCase()}`], [A, B]],
    ['id in maiuscolo nella forma --ids=', [`--ids=${C.toUpperCase()}`], [C]],
    ['un id ripetuto', ['--ids', `${B},${A},${B}`], [B, A]],
    ['lo stesso id in minuscolo e in maiuscolo', ['--ids', `${A},${C},${A.toUpperCase()}`], [A, C]],
  ])('BIL-013: --ids con %s dà gli id in minuscolo, senza ripetizioni, nell’ordine dato', (_label, args, ids) => {
    expect(parsePurgeArgs(args)).toEqual({ ok: true, ids });
  });

  it.each([
    ['--ids senza valore', ['--ids']],
    ['--ids con un valore vuoto', ['--ids', '']],
    ['--ids= con un valore vuoto', ['--ids=']],
    ['una sola virgola', ['--ids', ',']],
    ['solo virgole', ['--ids', ',,,']],
    ['solo virgole nella forma --ids=', ['--ids=,,']],
    ['un elemento vuoto in fondo', ['--ids', `${A},`]],
    ['un elemento vuoto in testa', ['--ids', `,${A}`]],
    ['un elemento vuoto in mezzo', ['--ids', `${A},,${B}`]],
    ['un valore che non è un uuid', ['--ids', 'non-un-uuid']],
    ['un uuid e un valore che non lo è', ['--ids', `${A},negozio-a`]],
    ['un uuid con un carattere in più', ['--ids', `${A}0`]],
    ['un uuid con un carattere in più in testa', ['--ids', `x${A}`]],
    ['un uuid preceduto da uno spazio', ['--ids', ` ${A}`]],
    ['un’opzione sconosciuta', ['--tutti']],
    ['un’opzione sconosciuta dopo --ids', ['--ids', A, '--live']],
    ['un argomento in più', ['--ids', A, B]],
    ['un id senza --ids', [A]],
    ['--ids ripetuto', ['--ids', A, '--ids', B]],
    ['--ids ripetuto nelle due forme', [`--ids=${A}`, '--ids', B]],
  ])('BIL-013: %s è un uso sbagliato', (_label, args) => {
    expect(parsePurgeArgs(args).ok).toBe(false);
  });
});

/** Gli stati di un abbonamento che non è finito: da annullare (decisione 6). */
const LIVE_STATUSES = ['active', 'trialing', 'past_due', 'unpaid', 'paused', 'incomplete'] as const;
/** Gli stati di un abbonamento finito: niente da annullare. */
const ENDED_STATUSES = ['canceled', 'incomplete_expired'] as const;

const FIRST_READ = 'alla prima lettura';
const AFTER_FAILED_CANCEL = 'alla rilettura dopo un annullamento fallito';

/** I casi: descrizione, decisione attesa, lettura dell'abbonamento, rilettura dopo un annullamento fallito. */
const VERDICTS: readonly (readonly [string, TestSubscriptionVerdict, SubscriptionRead, boolean])[] = [
  ...LIVE_STATUSES.flatMap((status) => [
    [`lo stato ${status} ${FIRST_READ}`, 'cancel', { status }, false] as const,
    [`lo stato ${status} ${AFTER_FAILED_CANCEL}`, 'skip_error', { status }, true] as const,
  ]),
  ...ENDED_STATUSES.flatMap((status) => [
    [`lo stato ${status} ${FIRST_READ}`, 'nothing', { status }, false] as const,
    [`lo stato ${status} ${AFTER_FAILED_CANCEL}`, 'nothing', { status }, true] as const,
  ]),
  [`resource_missing ${FIRST_READ}`, 'skip_missing', 'missing', false],
  [`resource_missing ${AFTER_FAILED_CANCEL}`, 'skip_missing', 'missing', true],
  [`un altro errore di Stripe ${FIRST_READ}`, 'skip_error', 'error', false],
  [`un altro errore di Stripe ${AFTER_FAILED_CANCEL}`, 'skip_error', 'error', true],
];

describe('abbonamento di un negozio di prova: la decisione (decisione 6 del piano di BIL-T09)', () => {
  it.each(VERDICTS)('BIL-013: %s dà «%s»', (_label, verdict, read, afterFailedCancel) => {
    expect(testSubscriptionVerdict(read, afterFailedCancel)).toBe(verdict);
  });
});

/**
 * Database finto: ogni proprietà letta (tranne `then`, che await cerca sui valori) si registra in `touched` come
 * `<nome>.<proprietà>`, e chiamarla lancia.
 */
function trap(name: string, touched: string[]): object {
  return new Proxy(
    {},
    {
      get(_target, key) {
        if (typeof key === 'string' && key !== 'then') touched.push(`${name}.${key}`);
        return () => {
          throw new Error(`purgeTestShops ha usato ${name}, che in questo caso non doveva toccare.`);
        };
      },
    },
  );
}

/**
 * Il contesto-trappola di purgeTestShops: database (db e pool), client Stripe e cancellazione dei file registrano ogni
 * uso in `touched` e lanciano. `pool` sostituisce la trappola del pool, per lasciar passare la sola lettura dei negozi.
 */
function trapContext(io: CliIo, touched: string[], pool: object = trap('pool', touched)): PurgeTestShopsContext {
  return {
    owner: { db: trap('db', touched), pool },
    stripe: () => {
      touched.push('stripe');
      throw new Error('purgeTestShops ha creato il client Stripe, che in questo caso non doveva creare.');
    },
    deleteFiles: async (shopId: string) => {
      touched.push(`deleteFiles:${shopId}`);
      throw new Error('purgeTestShops ha cancellato file, che in questo caso non doveva toccare.');
    },
    io,
  } as unknown as PurgeTestShopsContext;
}

describe('purgeTestShops con un elenco vuoto', () => {
  it('BIL-013: esce con 2 e una riga che dice «vuoto», senza toccare database, Stripe né file', async () => {
    const touched: string[] = [];
    const { io, out, err } = memoryIo();

    expect(await purgeTestShops(trapContext(io, touched), [])).toBe(2);
    expect(err()).toContain('vuoto');
    expect(out()).not.toContain('cancellato.');
    expect(touched).toEqual([]);
  });
});

describe('purgeTestShops con un elenco non valido o da normalizzare (05, nota della fase codice di BIL-T09)', () => {
  it.each([
    ['un uuid e un valore che non lo è', [A, 'non-un-uuid']],
    ['un uuid con un carattere in più in testa', [`x${A}`]],
    ['un uuid seguito da uno spazio', [`${A} `]],
  ])('BIL-013: con %s purgeTestShops esce con 2 senza toccare database, Stripe né file', async (_label, ids) => {
    const touched: string[] = [];
    const { io, out, err } = memoryIo();

    expect(await purgeTestShops(trapContext(io, touched), ids)).toBe(2);
    expect(err()).toContain('uuid');
    expect(err()).toContain('non ho toccato nulla');
    expect(out()).not.toContain('cancellat');
    expect(touched).toEqual([]);
  });

  it('BIL-013: purgeTestShops porta gli id in minuscolo e senza ripetizioni prima di leggerli', async () => {
    const touched: string[] = [];
    const { io, out, err } = memoryIo();
    // Passa solo la lettura dei negozi (testShopTargets, una pool.query), che non trova nessuno dei due id.
    const query = vi.fn<(text: string, values?: readonly unknown[]) => Promise<{ rows: unknown[] }>>(async () => ({
      rows: [],
    }));

    const code = await purgeTestShops(trapContext(io, touched, { query }), [D.toUpperCase(), E, D]);

    expect(code).toBe(3);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0]?.[1]).toEqual([[D, E]]);
    const lines = err().split('\n');
    expect(lines.filter((line) => line.startsWith(`${D}:`))).toEqual([`${D}: negozio inesistente, non toccato.`]);
    expect(lines.filter((line) => line.startsWith(`${E}:`))).toEqual([`${E}: negozio inesistente, non toccato.`]);
    expect(err()).not.toContain(D.toUpperCase());
    expect(out()).toContain('admin:purge-test-shops: 0 cancellati, 2 saltati.');
    expect(touched).toEqual([]);
  });
});

/**
 * Il comando con le dipendenze finte: la fabbrica del client Stripe e la cancellazione dei file di un negozio
 * registrano le chiamate e lanciano. La fabbrica di deleteFiles (che riceve l'ambiente e costruisce la funzione) può
 * essere chiamata quando il comando prepara il contesto: conta solo la cancellazione di un negozio, in `deletions`.
 */
function fakeCommand() {
  const deletions: string[] = [];
  const stripe = vi.fn<(key: string) => PurgeStripe>(() => {
    throw new Error('Client Stripe creato da un uso sbagliato di admin:purge-test-shops.');
  });
  const deleteFiles = () => async (shopId: string) => {
    deletions.push(shopId);
    throw new Error('File cancellati da un uso sbagliato di admin:purge-test-shops.');
  };
  return { stripe, deletions, command: createAdminPurgeTestShopsCommand({ stripe, deleteFiles }) };
}

/** Esegue `admin:purge-test-shops <argomenti>` con runCli e l'ambiente valido del CLI più le variabili date. */
async function runCommand(cliCommand: CliCommand, args: readonly string[], extra: Record<string, string | undefined>) {
  const { io, out, err } = memoryIo();
  const code = await runCli([NAME, ...args], { ...validCliEnv(), ...extra }, { [NAME]: cliCommand }, io);
  return { code, out: out(), err: err() };
}

describe('admin:purge-test-shops: argomenti e chiave Stripe prima di ogni connessione (decisione 7)', () => {
  it('BIL-013: il comando registrato non è più il segnaposto e la descrizione resta quella dell’elenco', () => {
    expect(command.run).not.toBe(notYetAvailable);
    expect(command.description).toBe('[--ids <id,…>] — cancella i negozi di prova (BIL-T09).');
  });

  it.each([
    ['senza STRIPE_SECRET_KEY', ['--ids', A], undefined],
    ['con STRIPE_SECRET_KEY vuota', ['--ids', A], ''],
    ['con il segnaposto', ['--ids', A], 'placeholder-stripe-secret'],
    ['con una chiave reale', ['--ids', A], LIVE_KEY],
    ['con una chiave sk_test_ che contiene CAMBIA', ['--ids', A], 'sk_test_CAMBIA'],
    ['con CAMBIA in mezzo alla chiave', ['--ids', `${A},${B}`], 'sk_test_VALORE-CAMBIA-BILT09'],
    ['senza --ids (tutti i negozi di prova) e con il segnaposto', [], 'placeholder-stripe-secret'],
  ] as const)(
    'BIL-013: %s il comando esce con 2, nomina STRIPE_SECRET_KEY senza il valore e non apre il database',
    async (_label, args, key) => {
      const fake = fakeCommand();
      const result = await runCommand(fake.command, args, { STRIPE_SECRET_KEY: key });
      expect(result.code).toBe(2);
      expect(result.err).toContain('STRIPE_SECRET_KEY');
      if (key !== undefined && key !== '') {
        for (const text of [result.out, result.err]) expect(text).not.toContain(key);
      }
      expect(createOwnerConnection).not.toHaveBeenCalled();
      expect(fake.stripe).not.toHaveBeenCalled();
      expect(fake.deletions).toEqual([]);
    },
  );

  it.each([
    ['--ids senza valore', ['--ids']],
    ['--ids con un valore vuoto', ['--ids', '']],
    ['solo virgole', ['--ids', ',,']],
    ['un elemento vuoto', ['--ids', `${A},`]],
    ['un valore che non è un uuid', ['--ids', `${A},non-un-uuid`]],
    ['un’opzione sconosciuta', ['--tutti']],
    ['--ids ripetuto', ['--ids', A, '--ids', B]],
  ] as const)(
    'BIL-013: con %s il comando esce con 2 e l’uso di --ids, senza aprire il database né chiamare Stripe',
    async (_label, args) => {
      const fake = fakeCommand();
      const result = await runCommand(fake.command, args, { STRIPE_SECRET_KEY: TEST_KEY });
      expect(result.code).toBe(2);
      expect(result.err).toContain('--ids');
      expect(createOwnerConnection).not.toHaveBeenCalled();
      expect(fake.stripe).not.toHaveBeenCalled();
      expect(fake.deletions).toEqual([]);
      for (const text of [result.out, result.err]) expect(text).not.toContain(TEST_KEY);
    },
  );

  it('BIL-013: con argomenti e chiave validi il comando apre la connessione del proprietario con DATABASE_OWNER_URL (qui finta: fallisce, e runCli esce con 1)', async () => {
    const fake = fakeCommand();
    const result = await runCommand(fake.command, ['--ids', A], { STRIPE_SECRET_KEY: TEST_KEY });
    expect(result.code).toBe(1);
    expect(createOwnerConnection).toHaveBeenCalledTimes(1);
    expect(createOwnerConnection).toHaveBeenCalledWith(validCliEnv().DATABASE_OWNER_URL);
    expect(fake.stripe).not.toHaveBeenCalled();
    expect(fake.deletions).toEqual([]);
    for (const text of [result.out, result.err]) expect(text).not.toContain(TEST_KEY);
  });
});

/**
 * La prossima connessione del proprietario aperta dal comando è finta: la lettura dei negozi (pool.query, che
 * restituisce o lancia quello che dà `read`) e la chiusura si registrano in `events`. La chiusura finisce solo dopo un
 * giro di timer: «closed» c'è al ritorno del comando solo se il comando l'ha aspettata. Con `closeError` la chiusura,
 * finito il giro di timer, lancia quell'errore. Il resto del database (db) è una trappola.
 */
function fakeOwnerConnection(
  events: string[],
  touched: string[],
  read: () => Promise<{ rows: unknown[] }>,
  closeError?: Error,
): void {
  const connection = {
    db: trap('db', touched),
    pool: {
      query: async () => {
        events.push('query');
        return read();
      },
    },
    close: async () => {
      events.push('close');
      await new Promise((resolve) => setTimeout(resolve, 0));
      events.push('closed');
      if (closeError !== undefined) throw closeError;
    },
  };
  vi.mocked(createOwnerConnection).mockReturnValueOnce(connection as unknown as OwnerConnection);
}

describe('admin:purge-test-shops: la connessione del proprietario si chiude alla fine (owner-client.ts)', () => {
  afterEach(() => {
    // Una connessione finta rimasta inusata (un caso fallito prima di aprirla) non passa al caso dopo: torna quella
    // che lancia, del vi.mock in cima al file.
    vi.mocked(createOwnerConnection).mockReset();
  });

  it('BIL-013: con un negozio saltato (uscita 3) il comando chiude la connessione del proprietario una volta, dopo la lettura, e ne aspetta la fine', async () => {
    const events: string[] = [];
    const touched: string[] = [];
    fakeOwnerConnection(events, touched, async () => ({ rows: [] }));
    const fake = fakeCommand();

    const result = await runCommand(fake.command, ['--ids', A], { STRIPE_SECRET_KEY: TEST_KEY });

    expect(result.code).toBe(3);
    expect(result.err).toContain(`${A}: negozio inesistente, non toccato.`);
    expect(result.out).toContain('admin:purge-test-shops: 0 cancellati, 1 saltati.');
    expect(events).toEqual(['query', 'close', 'closed']);
    expect(touched).toEqual([]);
    expect(fake.stripe).not.toHaveBeenCalled();
    expect(fake.deletions).toEqual([]);
  });

  it('BIL-013: dopo un errore imprevisto della lettura dei negozi (uscita 1 da runCli) il comando chiude lo stesso la connessione, una volta, e ne aspetta la fine', async () => {
    const events: string[] = [];
    const touched: string[] = [];
    fakeOwnerConnection(events, touched, async () => {
      throw new Error('Database non raggiungibile (finto).');
    });
    const fake = fakeCommand();

    const result = await runCommand(fake.command, ['--ids', A], { STRIPE_SECRET_KEY: TEST_KEY });

    expect(result.code).toBe(1);
    expect(events).toEqual(['query', 'close', 'closed']);
    expect(touched).toEqual([]);
    expect(fake.stripe).not.toHaveBeenCalled();
    expect(fake.deletions).toEqual([]);
  });

  it('BIL-013: una chiusura della connessione che fallisce non cambia il codice d’uscita: con un negozio saltato resta 3, senza l’errore della chiusura', async () => {
    const events: string[] = [];
    const touched: string[] = [];
    fakeOwnerConnection(events, touched, async () => ({ rows: [] }), new Error('Chiusura non riuscita (finta).'));
    const fake = fakeCommand();

    const result = await runCommand(fake.command, ['--ids', A], { STRIPE_SECRET_KEY: TEST_KEY });

    expect(result.code).toBe(3);
    expect(result.out).toContain('admin:purge-test-shops: 0 cancellati, 1 saltati.');
    for (const text of [result.out, result.err]) expect(text).not.toContain('Chiusura non riuscita');
    expect(events).toEqual(['query', 'close', 'closed']);
    expect(touched).toEqual([]);
    expect(fake.stripe).not.toHaveBeenCalled();
    expect(fake.deletions).toEqual([]);
  });

  it('BIL-013: dopo un errore imprevisto della lettura dei negozi, una chiusura che fallisce non prende il posto dell’errore: runCli esce con 1 e riporta l’errore della lettura', async () => {
    const events: string[] = [];
    const touched: string[] = [];
    fakeOwnerConnection(
      events,
      touched,
      async () => {
        throw new Error('Database non raggiungibile (finto).');
      },
      new Error('Chiusura non riuscita (finta).'),
    );
    const fake = fakeCommand();

    const result = await runCommand(fake.command, ['--ids', A], { STRIPE_SECRET_KEY: TEST_KEY });

    expect(result.code).toBe(1);
    expect(result.err).toContain('Database non raggiungibile (finto).');
    for (const text of [result.out, result.err]) expect(text).not.toContain('Chiusura non riuscita');
    expect(events).toEqual(['query', 'close', 'closed']);
    expect(touched).toEqual([]);
    expect(fake.stripe).not.toHaveBeenCalled();
    expect(fake.deletions).toEqual([]);
  });
});
