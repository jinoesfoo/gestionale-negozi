import { EventEmitter } from 'node:events';
import { Client } from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CliIo } from '@/cli/run';
import { runIsolationCheck } from '@/isolation-check';
import { createIsolationAppConnection } from '@/server/db/owner-client';
import { captureConsole } from '../fixtures/console';
import { recognizableValues, type TestEnv, validCliEnv, without } from '../fixtures/env';

// I controlli dell'ambiente di isolation-check (05 BIL-T09, decisione 9 del piano; 01 §Variabili d'ambiente, righe
// di STRIPE_SECRET_KEY e ISOLATION_APP_DATABASE_URL; FON-002). Prima di creare qualcosa runIsolationCheck valida lo
// schema del CLI (parseCliEnv), poi vuole ISOLATION_APP_DATABASE_URL (app_user, per i controlli con e senza contesto) e
// una STRIPE_SECRET_KEY che inizia con sk_test_ e non contiene CAMBIA, perché pulisce i suoi negozi di prova con lo
// stesso codice di admin:purge-test-shops. Se qualcosa manca o non vale esce con 1, nomina la variabile sullo
// standard error, mai i valori, e non si collega al database. L'ordine dei tre controlli è fissato (05 BIL-T09, «Scelte
// fissate dai test»: prima ISOLATION_APP_DATABASE_URL, poi la chiave): con più variabili sbagliate insieme si ferma al
// primo controllo che non passa e scrive una sola riga, che nomina solo le variabili di quel controllo. Gli indirizzi
// dei database sono validi per lo schema ma su una porta dove non risponde nessuno (127.0.0.1:1), e una spia su
// Client.prototype.connect di pg (la stessa istanza del codice in src/, come nei test che spiano
// Client.prototype.query) vede ogni tentativo di collegamento: il test non dipende da un database. Il controllo
// positivo prova che con l'ambiente valido isolation-check supera i controlli e prova a collegarsi (la spia lo vede), e
// che senza database non riesce. Il caso che lo segue ne fissa l'esito: il collegamento rifiutato ferma i controlli
// prima del primo negozio di prova, runIsolationCheck risolve con 1 (non rifiuta) e scrive una sola riga, con il codice
// di Node dell'errore (ECONNREFUSED, o un altro codice di sistema; mai il nome «Error» né «senza codice», che
// vorrebbero dire il codice perso) e mai il suo messaggio, che contiene l'indirizzo (05 BIL-T09, fase codice: un errore
// imprevisto scrive solo il suo codice; 00 §4.2); niente pulizia e niente comando da rilanciare, perché la pulizia gira
// solo se ha creato negozi (decisione 9). La connessione di app_user dei controlli con e senza contesto la crea
// createIsolationAppConnection di owner-client.ts, con un pool di una sola connessione (decisione 9; 01 §Client del
// database): crearla non apre nessun collegamento. Il pool ascolta gli errori delle sue connessioni inattive, e ogni
// connessione che apre riceve un ascoltatore suo (R4-1 della revisione della fase codice): il controllo senza contesto
// di NEG-003 tiene una connessione fuori dal pool, e la sua caduta, senza ascoltatori, terminerebbe il processo prima
// della pulizia dei negozi di prova. Tutti e due scrivono solo il codice dell'errore, o «senza codice», mai il
// messaggio (00 §4.2). Quei casi emettono a mano 'error' e 'connect' sul pool, come pg-pool, e 'error' sulle
// connessioni finte, EventEmitter veri come i client di pg (senza ascoltatori, emit('error') lancia: un ascoltatore che
// manca, o che vale una volta sola, fa fallire il caso), e leggono la console con captureConsole: nessun collegamento.

const STRIPE_TEST_KEY = 'sk_test_' + 'VALORE-PROVA-BILT09';

/** Gli indirizzi dei database: validi per lo schema del CLI, su una porta dove non risponde nessun database. */
const UNREACHABLE_DATABASES = {
  DATABASE_OWNER_URL: 'postgres://app_owner:VALORE-PROVA-PW-OWNER@127.0.0.1:1/app',
  ISOLATION_APP_DATABASE_URL: 'postgres://app_user:VALORE-PROVA-PW-APP@127.0.0.1:1/app',
};

/** L'ambiente valido di isolation-check: lo schema del CLI, l'indirizzo di app_user e la chiave Stripe di test. */
function validEnv(): TestEnv {
  return { ...validCliEnv(), ...UNREACHABLE_DATABASES, STRIPE_SECRET_KEY: STRIPE_TEST_KEY };
}

/** Uscite in memoria. */
function memoryIo() {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = { out: (line) => out.push(line), err: (line) => err.push(line) };
  return { io, out, err };
}

function expectNoValues(text: string, env: TestEnv, label: string) {
  for (const value of recognizableValues(env)) expect(text, label).not.toContain(value);
}

const spyOnConnect = () => vi.spyOn(Client.prototype, 'connect');
let connect: ReturnType<typeof spyOnConnect>;

beforeEach(() => {
  connect = spyOnConnect();
});

afterEach(() => {
  vi.restoreAllMocks();
});

interface RefusedCase {
  label: string;
  env: TestEnv;
  /** Le variabili che lo standard error deve nominare. */
  variables: readonly string[];
}

/** Ogni caso: uscita 1, le variabili nominate sullo standard error, nessun valore scritto, nessun collegamento. */
async function expectRefused(cases: readonly RefusedCase[]) {
  for (const { label, env, variables } of cases) {
    connect.mockClear();
    const { io, out, err } = memoryIo();
    expect(await runIsolationCheck(env, io), label).toBe(1);
    for (const name of variables) expect(err.join('\n'), label).toContain(name);
    expectNoValues([...out, ...err].join('\n'), env, label);
    expect(out.join('\n'), label).not.toContain('nessuna violazione');
    expect(connect, label).not.toHaveBeenCalled();
  }
}

describe('isolation-check: ambiente controllato prima del database', () => {
  it('FON-002: con lo schema del CLI non valido esce con 1 e nomina le variabili sbagliate, senza valori e senza collegarsi', async () => {
    await expectRefused([
      {
        label: 'senza DATABASE_OWNER_URL e S3_BUCKET',
        env: without(without(validEnv(), 'DATABASE_OWNER_URL'), 'S3_BUCKET'),
        variables: ['DATABASE_OWNER_URL', 'S3_BUCKET'],
      },
      {
        label: 'ISOLATION_APP_DATABASE_URL che non è un indirizzo postgres',
        env: { ...validEnv(), ISOLATION_APP_DATABASE_URL: 'http://127.0.0.1:1/VALORE-PROVA-APP' },
        variables: ['ISOLATION_APP_DATABASE_URL'],
      },
      {
        label: 'S3_SECRET_ACCESS_KEY con CAMBIA',
        env: { ...validEnv(), S3_SECRET_ACCESS_KEY: 'CAMBIA-VALORE-PROVA-S3-SECRET' },
        variables: ['S3_SECRET_ACCESS_KEY'],
      },
    ]);
  });

  it('FON-002: senza ISOLATION_APP_DATABASE_URL (assente o vuota) esce con 1 e la nomina, senza valori e senza collegarsi', async () => {
    await expectRefused([
      {
        label: 'assente',
        env: without(validEnv(), 'ISOLATION_APP_DATABASE_URL'),
        variables: ['ISOLATION_APP_DATABASE_URL'],
      },
      {
        label: 'vuota',
        env: { ...validEnv(), ISOLATION_APP_DATABASE_URL: '' },
        variables: ['ISOLATION_APP_DATABASE_URL'],
      },
    ]);
  });

  it('FON-002: con STRIPE_SECRET_KEY assente, vuota, segnaposto, che non inizia con sk_test_ o che contiene CAMBIA esce con 1 e la nomina, senza valori e senza collegarsi', async () => {
    const keys: Record<string, string> = {
      vuota: '',
      segnaposto: 'placeholder-stripe-secret',
      'chiave reale sk_live_': 'sk_live_VALORE-PROVA-BILT09',
      'chiave ristretta rk_test_': 'rk_test_VALORE-PROVA-BILT09',
      'chiave sk_test_ con CAMBIA': 'sk_test_VALORE-PROVA-CAMBIA-BILT09',
    };
    await expectRefused([
      { label: 'assente', env: without(validEnv(), 'STRIPE_SECRET_KEY'), variables: ['STRIPE_SECRET_KEY'] },
      ...Object.entries(keys).map(([label, key]) => ({
        label,
        env: { ...validEnv(), STRIPE_SECRET_KEY: key },
        variables: ['STRIPE_SECRET_KEY'],
      })),
    ]);
  });

  it('FON-002: controlla lo schema del CLI, poi ISOLATION_APP_DATABASE_URL, poi la chiave Stripe: con più variabili sbagliate insieme esce con 1 e scrive una sola riga, che nomina solo la prima, senza valori e senza collegarsi', async () => {
    // Senza ISOLATION_APP_DATABASE_URL e con una chiave sk_live_: lo schema del CLI le accetta tutte e due (la prima è
    // facoltativa, la chiave la controllano solo i comandi che la usano), quindi la riga la sceglie l'ordine dei
    // controlli di isolation-check. Togliendo anche S3_BUCKET, lo schema del CLI viene prima di tutte e due.
    const appUrlAndKey: TestEnv = {
      ...without(validEnv(), 'ISOLATION_APP_DATABASE_URL'),
      STRIPE_SECRET_KEY: 'sk_live_' + 'VALORE-PROVA-BILT09',
    };
    const cases = [
      {
        label: 'ISOLATION_APP_DATABASE_URL e chiave sbagliate',
        env: appUrlAndKey,
        named: 'ISOLATION_APP_DATABASE_URL',
        notNamed: ['STRIPE_SECRET_KEY'],
      },
      {
        label: 'S3_BUCKET, ISOLATION_APP_DATABASE_URL e chiave sbagliate',
        env: without(appUrlAndKey, 'S3_BUCKET'),
        named: 'S3_BUCKET',
        notNamed: ['ISOLATION_APP_DATABASE_URL', 'STRIPE_SECRET_KEY'],
      },
    ];
    for (const { label, env, named, notNamed } of cases) {
      connect.mockClear();
      const { io, out, err } = memoryIo();
      expect(await runIsolationCheck(env, io), label).toBe(1);
      expect(err, label).toHaveLength(1);
      expect(err[0], label).toContain(named);
      for (const name of notNamed) expect(err[0], label).not.toContain(name);
      expect(out, label).toEqual([]);
      expect(connect, label).not.toHaveBeenCalled();
      expectNoValues([...out, ...err].join('\n'), env, label);
    }
  });

  it('FON-002: con l’ambiente valido supera i controlli e prova a collegarsi; senza database non riesce e non scrive valori (controllo positivo)', async () => {
    const env = validEnv();
    const { io, out, err } = memoryIo();
    const outcome = await runIsolationCheck(env, io).then(
      (code) => ({ code, error: undefined as unknown }),
      (error: unknown) => ({ code: undefined, error }),
    );
    // La spia vede il collegamento: i casi qui sopra la provano davvero.
    expect(connect).toHaveBeenCalled();
    // Un controllo che non ha potuto collegarsi non riesce: un errore, oppure un codice diverso da 0.
    expect(outcome.code).not.toBe(0);
    expect(out.join('\n')).not.toContain('nessuna violazione');
    const message = outcome.error instanceof Error ? outcome.error.message : String(outcome.error ?? '');
    expectNoValues([...out, ...err, message].join('\n'), env, 'controllo positivo');
  });

  it('FON-002 BIL-013 00§4.2: con il database irraggiungibile risolve con 1 e scrive una sola riga, con il codice dell’errore e senza il suo messaggio; niente pulizia, perché non ha creato negozi', async () => {
    const env = validEnv();
    const { io, out, err } = memoryIo();
    // L'await fa fallire il test se runIsolationCheck rifiuta: l'errore imprevisto deve diventare l'uscita 1.
    const code = await runIsolationCheck(env, io);
    expect(code).toBe(1);
    // Il collegamento per il primo negozio di prova è rifiutato: nessun negozio creato, nessuna riga su out.
    expect(connect).toHaveBeenCalled();
    expect(out).toEqual([]);
    // Una sola riga, con il solo codice di Node dell'errore di rete (ECONNREFUSED con 127.0.0.1:1; la regola accetta
    // anche un altro codice di sistema, «E» seguita da maiuscole, cifre o «_», se la rete ferma il collegamento in un
    // altro modo), mai il nome «Error» né «senza codice», che vorrebbero dire il codice perso, e mai il messaggio
    // «connect ECONNREFUSED 127.0.0.1:1». Senza negozi creati la pulizia non parte: niente riga di
    // admin:purge-test-shops sull'elenco vuoto e niente comando da rilanciare.
    expect(err).toHaveLength(1);
    expect(err[0]).toMatch(
      /^isolation-check: controlli interrotti da un errore \(E[A-Z0-9_]+\): il controllo non è riuscito\.$/,
    );
    expect(err.join('\n')).not.toContain('127.0.0.1');
    expect(err.join('\n')).not.toContain('admin:purge-test-shops');
    expectNoValues([...out, ...err].join('\n'), env, 'database irraggiungibile');
  });
});

describe('isolation-check: la connessione di app_user', () => {
  /** Il messaggio degli errori delle connessioni finte: testo libero, con la password di app_user, mai nel log. */
  const DROPPED_MESSAGE = 'testo libero della caduta, con la password VALORE-PROVA-PW-APP';

  /** Un errore di connessione caduta, con il suo codice o senza. */
  const dropped = (code?: string) => Object.assign(new Error(DROPPED_MESSAGE), code === undefined ? {} : { code });

  /** Nessuna riga della console porta il messaggio dell'errore o la password che contiene (00 §4.2). */
  function expectNoMessage(lines: readonly string[]) {
    expect(lines.join('\n')).not.toContain('testo libero');
    expect(lines.join('\n')).not.toContain('VALORE-PROVA-PW-APP');
  }

  it('NEG-003: createIsolationAppConnection crea un pool di una sola connessione, senza collegarsi', async () => {
    const connection = createIsolationAppConnection(UNREACHABLE_DATABASES.ISOLATION_APP_DATABASE_URL);
    try {
      expect(connection.pool.options.max).toBe(1);
      expect(connect).not.toHaveBeenCalled();
    } finally {
      await connection.close();
    }
  });

  it('NEG-003 00§4.2: una connessione inattiva del pool di app_user che cade non termina il processo e il log ne scrive solo il codice (R4-1)', async () => {
    const connection = createIsolationAppConnection(UNREACHABLE_DATABASES.ISOLATION_APP_DATABASE_URL);
    try {
      // Come pg-pool quando cade una connessione libera: 'error' sul pool, con l'errore e la connessione. Senza
      // ascoltatori emit lancerebbe l'errore, e captureConsole rifiuterebbe.
      const { result, logged } = await captureConsole(() => [
        connection.pool.emit('error', dropped('57P01'), new EventEmitter()),
        connection.pool.emit('error', dropped(), new EventEmitter()),
      ]);
      expect(result).toEqual([true, true]);
      const expected = [
        'Connessione inattiva di app_user caduta (57P01).',
        'Connessione inattiva di app_user caduta (senza codice).',
      ];
      expect(logged.errors).toEqual(expected);
      expect(logged.all).toEqual(expected);
      expectNoMessage(logged.all);
      expect(connect).not.toHaveBeenCalled();
    } finally {
      await connection.close();
    }
  });

  it('NEG-003 00§4.2: ogni connessione che il pool di app_user apre riceve un suo ascoltatore di errori, che ne scrive solo il codice: la connessione tenuta fuori dal pool dal controllo senza contesto, se cade, non termina il processo prima della pulizia (R4-1)', async () => {
    const connection = createIsolationAppConnection(UNREACHABLE_DATABASES.ISOLATION_APP_DATABASE_URL);
    try {
      // Come i client di pg: EventEmitter veri, che senza ascoltatori di 'error' lanciano. pg-pool emette 'connect' per
      // ogni connessione che apre: la seconda è quella che apre dopo la caduta della prima (max 1). Una connessione
      // presa dal pool non ha più l'ascoltatore del pool: le resta solo il suo.
      const first = new EventEmitter();
      const second = new EventEmitter();
      connection.pool.emit('connect', first);
      connection.pool.emit('connect', second);
      expect([first.listenerCount('error'), second.listenerCount('error')]).toEqual([1, 1]);

      // L'ascoltatore resta dopo il primo errore: la stessa connessione può emetterne un altro, anche senza codice.
      const { result, logged } = await captureConsole(() => [
        first.emit('error', dropped('ECONNRESET')),
        first.emit('error', dropped()),
        second.emit('error', dropped('57P01')),
      ]);
      expect(result).toEqual([true, true, true]);
      const expected = [
        'Connessione di app_user caduta (ECONNRESET).',
        'Connessione di app_user caduta (senza codice).',
        'Connessione di app_user caduta (57P01).',
      ];
      expect(logged.errors).toEqual(expected);
      expect(logged.all).toEqual(expected);
      expectNoMessage(logged.all);
      expect(connect).not.toHaveBeenCalled();
    } finally {
      await connection.close();
    }
  });
});
