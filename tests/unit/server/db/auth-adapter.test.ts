import { inspect } from 'node:util';
import type { DBAdapter } from '@better-auth/core/db/adapter';
import { isUniqueViolation } from '@better-auth/core/db/internal';
import { BetterAuthError } from '@better-auth/core/error';
import type { BetterAuthOptions } from 'better-auth';
import { APIError } from 'better-auth/api';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { DatabaseError } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { withoutDbValues } from '@/server/db/auth-adapter';
import { DbError } from '@/server/db/errors';

// L'involucro dell'adattatore di Better Auth (03, riga di ACC-T03, nota (l) della quinta revisione; 00 §4.2 e §6). Il
// DrizzleQueryError di drizzle-orm 0.45.4 mette nel messaggio i parametri della query (per esempio il token della
// sessione), e Better Auth 1.7.29 lo scrive nel log così com'è. withoutDbValues riceve la factory di drizzleAdapter e
// ne restituisce una che crea l'adattatore con la factory originale, ne sostituisce i metodi sullo stesso oggetto e
// restituisce quell'oggetto: ogni metodo che è una funzione, tranne createSchema, rilancia toDbError(error);
// transaction rilancia allo stesso modo e passa alla callback l'adattatore con i metodi sostituiti, senza sostituirli
// di nuovo su un oggetto che li ha già (senza transaction: true la callback riceve proprio l'oggetto restituito). Lo
// stesso oggetto, perché il controllo dello schema di Better Auth è legato all'oggetto (registerSchemaCheck, una
// WeakMap). L'adattatore finto ha la forma di quello di createAdapterFactory di @better-auth/core.

const TOKEN = 'token-della-sessione-segreto';
const QUERY = 'select "id", "token", "userId" from "session" where "session"."token" = $1 limit $2';
const PARAMS = [TOKEN, 1];
const OPTIONS = { appName: 'Prova' } satisfies BetterAuthOptions;

/**
 * I metodi dell'adattatore della factory di Better Auth 1.7.29 che vanno al database, tranne transaction, che ha le sue
 * prove più sotto; createSchema resta quello originale.
 */
const METHODS = [
  'create',
  'findOne',
  'findMany',
  'count',
  'update',
  'updateMany',
  'delete',
  'deleteMany',
  'consumeOne',
  'incrementOne',
] as const;

type Adapter = Record<string, unknown>;
type Callback = (trx: Adapter) => Promise<unknown>;

interface PgFields {
  code: string;
  message: string;
  constraint?: string;
  detail?: string;
}

/** Il DatabaseError di pg come lo costruisce il driver, come pgError() di tests/unit/server/db/errors.test.ts. */
function pgError({ message, ...fields }: PgFields): Error {
  return Object.assign(new DatabaseError(message, 0, 'error'), { severity: 'ERROR' }, fields);
}

const CONNECTION_KILLED = () =>
  pgError({ code: '57P01', message: 'terminating connection due to administrator command' });

/** L'errore di drizzle-orm 0.45.4 per una query fallita: la query e il token nel messaggio, l'errore in cause. */
function queryError(cause: Error = CONNECTION_KILLED()): DrizzleQueryError {
  return new DrizzleQueryError(QUERY, PARAMS, cause);
}

/**
 * Un adattatore finto con la forma di quello della factory di Better Auth: id, options, createSchema, i metodi del
 * database, che eseguono `behavior` con il nome del metodo e gli argomenti ricevuti, e transaction, che passa alla
 * callback lo stesso oggetto (createAsIsTransaction, cioè senza transaction: true).
 */
function fakeAdapter(behavior: (method: string, args: unknown[]) => Promise<unknown>): Adapter {
  const adapter: Adapter = {
    id: 'drizzle',
    options: { adapterConfig: { adapterId: 'drizzle', adapterName: 'Drizzle Adapter' } },
    createSchema: async () => ({ code: '', path: 'schema.ts' }),
  };
  for (const method of METHODS) adapter[method] = (...args: unknown[]) => behavior(method, args);
  adapter.transaction = (callback: Callback) => callback(adapter);
  return adapter;
}

const asDbAdapter = (adapter: Adapter) => adapter as unknown as DBAdapter<BetterAuthOptions>;

/** L'adattatore che Better Auth riceve chiamando con le opzioni la factory restituita da withoutDbValues. */
function wrap(adapter: Adapter): Adapter {
  return withoutDbValues(() => asDbAdapter(adapter))(OPTIONS) as unknown as Adapter;
}

/** Chiama un metodo dell'adattatore come lo chiama Better Auth, con un solo oggetto: il modello e le condizioni. */
function call(adapter: Adapter, method: string, input: unknown = { model: 'session', where: [] }): Promise<unknown> {
  return (adapter[method] as (input: unknown) => Promise<unknown>)(input);
}

/** Chiama transaction dell'adattatore con la callback data. */
function transaction(adapter: Adapter, callback: Callback): Promise<unknown> {
  return (adapter.transaction as (callback: Callback) => Promise<unknown>)(callback);
}

/** L'errore con cui fallisce `run`; il test fallisce se `run` riesce. */
async function rejectionOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error('la chiamata doveva fallire');
}

/** Un DbError con il codice dato, senza il token, la query e il messaggio di drizzle, neanche in util.inspect. */
function expectDbErrorWithoutValues(error: unknown, code: string): void {
  expect(error).toBeInstanceOf(DbError);
  expect((error as DbError).code).toBe(code);
  const text = inspect(error, { depth: null });
  for (const value of [TOKEN, QUERY, 'Failed query', 'params:']) expect(text).not.toContain(value);
}

describe('withoutDbValues', () => {
  it.each(METHODS)(
    '00§4.2: %s rilancia il DrizzleQueryError con il token fra i parametri come DbError con il solo codice SQLSTATE, senza il token neanche in util.inspect',
    async (method) => {
      const wrapped = wrap(fakeAdapter(() => Promise.reject(queryError())));
      expectDbErrorWithoutValues(await rejectionOf(() => call(wrapped, method)), '57P01');
    },
  );

  it('00§4.2: vale per ogni metodo che è una funzione, anche uno che Better Auth 1.7.29 non ha, mentre createSchema resta quello originale', async () => {
    const adapter = fakeAdapter(() => Promise.resolve(null));
    adapter.upsert = () => Promise.reject(queryError());
    const { createSchema } = adapter;
    const wrapped = wrap(adapter);
    expectDbErrorWithoutValues(await rejectionOf(() => call(wrapped, 'upsert')), '57P01');
    expect(wrapped.createSchema).toBe(createSchema);
  });

  it('00§4.2: un duplicato esce come DbError con il codice 23505 al primo livello, che isUniqueViolation di Better Auth riconosce, e con il nome del vincolo, senza il valore', async () => {
    const duplicate = pgError({
      code: '23505',
      message: 'duplicate key value violates unique constraint "session_token_unique"',
      constraint: 'session_token_unique',
      detail: `Key (token)=(${TOKEN}) already exists.`,
    });
    const wrapped = wrap(fakeAdapter(() => Promise.reject(queryError(duplicate))));
    const error = await rejectionOf(() => call(wrapped, 'create'));
    expectDbErrorWithoutValues(error, '23505');
    expect(error).toMatchObject({ code: '23505', constraint: 'session_token_unique' });
    expect(isUniqueViolation(error)).toBe(true);
  });

  it('00§4.2: un DrizzleQueryError senza codice SQLSTATE (connessione persa) esce come la sua cause, che non porta la query né i parametri', async () => {
    const cause = new Error('Connection terminated unexpectedly');
    const wrapped = wrap(fakeAdapter(() => Promise.reject(queryError(cause))));
    expect(await rejectionOf(() => call(wrapped, 'findOne'))).toBe(cause);
  });

  it('00§4.2: il metodo originale riceve gli stessi argomenti; gli errori che non vengono dal database (APIError, BetterAuthError) e i risultati passano invariati, anche attraverso transaction', async () => {
    const apiError = new APIError('BAD_REQUEST', { code: 'INVALID_TOKEN', message: 'Invalid token' });
    const authError = new BetterAuthError('Errore di Better Auth.');
    const row = { id: 'riga-di-prova', token: TOKEN };
    const outcomes: Record<string, () => Promise<unknown>> = {
      findOne: () => Promise.resolve(row),
      create: () => Promise.reject(apiError),
      update: () => Promise.reject(authError),
    };
    const received: Record<string, unknown[]> = {};
    const wrapped = wrap(
      fakeAdapter((method, args) => {
        received[method] = args;
        return (outcomes[method] ?? (() => Promise.resolve(null)))();
      }),
    );
    const input = { model: 'session', where: [{ field: 'token', value: TOKEN }] };
    expect(await call(wrapped, 'findOne', input)).toBe(row);
    expect(received.findOne, 'findOne riceve lo stesso oggetto, da solo').toEqual([input]);
    expect(received.findOne?.[0]).toBe(input);
    expect(await rejectionOf(() => call(wrapped, 'create', input))).toBe(apiError);
    expect(received.create?.[0], 'create riceve lo stesso oggetto').toBe(input);
    expect(await rejectionOf(() => call(wrapped, 'update'))).toBe(authError);
    // transaction restituisce il risultato della callback (runWithTransaction di Better Auth lo usa, per esempio con
    // consumeVerificationValue) e lascia passare gli errori che non vengono dal database.
    expect(await transaction(wrapped, async () => row)).toBe(row);
    expect(await rejectionOf(() => transaction(wrapped, () => Promise.reject(apiError)))).toBe(apiError);
    expect(await rejectionOf(() => transaction(wrapped, () => Promise.reject(authError)))).toBe(authError);
  });

  it('00§4.2: dentro la callback di transaction ogni metodo dell’adattatore ricevuto rilancia DbError senza il token, sia quando è lo stesso oggetto (senza transaction: true) sia quando è un altro (con transaction: true)', async () => {
    const failing = () => Promise.reject(queryError());
    const separate = fakeAdapter(failing);
    // Con transaction: true la callback riceve un altro adattatore, creato dalla factory per la transazione.
    const forTransaction = fakeAdapter(failing);
    separate.transaction = (callback: Callback) => callback(forTransaction);
    let callbacks = 0;
    for (const wrapped of [wrap(fakeAdapter(failing)), wrap(separate)]) {
      await transaction(wrapped, async (trx) => {
        callbacks += 1;
        for (const method of METHODS) {
          expectDbErrorWithoutValues(await rejectionOf(() => call(trx, method)), '57P01');
        }
      });
    }
    expect(callbacks).toBe(2);
  });

  it('00§4.2: un DrizzleQueryError lanciato dalla callback, o con cui rifiuta la transaction originale, esce da transaction come DbError senza il token', async () => {
    const wrapped = wrap(fakeAdapter(() => Promise.resolve(null)));
    expectDbErrorWithoutValues(
      await rejectionOf(() => transaction(wrapped, () => Promise.reject(queryError()))),
      '57P01',
    );
    const refusing = fakeAdapter(() => Promise.resolve(null));
    refusing.transaction = () => Promise.reject(queryError());
    expectDbErrorWithoutValues(
      await rejectionOf(() => transaction(wrap(refusing), () => Promise.resolve(null))),
      '57P01',
    );
  });

  it('00§4.2: dopo due transazioni che passano lo stesso oggetto la callback riceve l’oggetto restituito, e i metodi e transaction sono le stesse funzioni di prima della prima chiamata', async () => {
    const wrapped = wrap(fakeAdapter(() => Promise.reject(queryError())));
    const names = [...METHODS, 'transaction'];
    const before = names.map((name) => wrapped[name]);
    let callbacks = 0;
    for (const round of [1, 2]) {
      await transaction(wrapped, async (trx) => {
        callbacks += 1;
        expect(trx, `transazione ${round}`).toBe(wrapped);
        expectDbErrorWithoutValues(await rejectionOf(() => call(trx, 'findOne')), '57P01');
      });
    }
    expect(callbacks, 'la callback gira a ogni transazione').toBe(2);
    names.forEach((name, index) => expect(wrapped[name], name).toBe(before[index]));
  });

  it('00§4.2: la factory restituita riceve le opzioni di Better Auth e restituisce lo stesso oggetto creato dalla factory originale, con id, options e createSchema invariati', () => {
    const adapter = fakeAdapter(() => Promise.resolve(null));
    const { id, options, createSchema } = adapter;
    const factory = vi.fn<(options: BetterAuthOptions) => DBAdapter<BetterAuthOptions>>(() => asDbAdapter(adapter));
    const created = withoutDbValues(factory)(OPTIONS);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(factory).toHaveBeenCalledWith(OPTIONS);
    expect(created).toBe(adapter);
    expect(adapter.id).toBe(id);
    expect(adapter.options).toBe(options);
    expect(adapter.createSchema).toBe(createSchema);
  });
});
