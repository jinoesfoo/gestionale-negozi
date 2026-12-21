import { EventEmitter } from 'node:events';
import { inspect } from 'node:util';
import { DatabaseError } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DbError } from '@/server/db/errors';

// Il modulo src/server/db/shop-purge.ts del lavoro shops.purge (05 BIL-013; note del piano di BIL-T09, decisioni 2, 4
// e 14, e nota R1-1 della fase codice), senza database: il pool di client.ts è sostituito da uno finto, e withShop di
// context.ts è quella vera, osservata da una spia, che prende la connessione dallo stesso pool finto. Le prove sul
// database vero stanno in tests/integration/worker/shop-purge.test.ts; qui c'è quello che lì non si vede.
// - purgeShop e la connessione presa dal pool, con la regola di NEG-T02 (02, nota (11) del piano) già seguita da
//   context.ts ed email-suppressions.ts: finché la tiene ne ascolta l'evento 'error', che senza ascoltatori
//   terminerebbe il worker a metà giro (il client finto è un EventEmitter vero, e senza ascoltatori emit('error')
//   lancia), e alla fine toglie l'ascoltatore. L'ascoltatore c'è in ogni momento in cui la tiene, dal BEGIN al
//   ROLLBACK, e resta dopo il primo evento: quando il socket della connessione fallisce (ECONNRESET), pg 8.23.1 emette
//   'error' due volte, con l'errore del socket e poi, alla chiusura, con «Connection terminated unexpectedly», e
//   rifiuta le istruzioni seguenti con «not queryable»; le prove fanno cadere così la connessione durante il BEGIN,
//   purge_shop e il COMMIT, e durante il ROLLBACK dopo un 55P03 di purge_shop (con un ascoltatore messo dopo il BEGIN,
//   tolto prima del ROLLBACK o registrato con once il processo terminerebbe). La distrugge, cioè la rilascia con un
//   errore, se ha emesso 'error', anche quando le istruzioni dopo rispondono, e se il ROLLBACK dopo un errore non
//   riesce; la restituisce al pool, cioè la rilascia senza errore, dopo il COMMIT e dopo un errore con il ROLLBACK
//   riuscito. Un errore di purge_shop esce come DbError con il solo codice (anche quando il ROLLBACK non riesce), dopo
//   il ROLLBACK e senza COMMIT; un errore della connessione, senza codice SQLSTATE (anche l'ECONNRESET del socket, il
//   cui code non è un SQLSTATE), esce invariato. Il SET LOCAL del lock_timeout non si guarda qui: lo prova, con il
//   valore in vigore a ogni istruzione, la prova d'integrazione con tests/fixtures/lock-timeouts.ts.
// - Gli errori del database come DbError, con il codice SQLSTATE e senza valori (00 §4.2; 02, riga 118; commento di
//   testa del modulo): shopsToPurge e releasePurgeNotice, che fanno una sola pool.query, e purgeShop quando non riesce
//   a prendere la connessione fanno uscire l'errore di pg come DbError, senza detail, hint e where e senza il valore
//   che PostgreSQL scrive nel messaggio di 22P02 e di 28000 (un DbError di quei codici ha il messaggio generico).
// - shopSubscriptionForPurge (decisione 4: la riga di subscriptions «letta nel contesto del negozio, in sola
//   lettura»): chiama withShop una sola volta, con l'id del negozio, userId null, actor system e readOnly true, e
//   alla connessione arriva una sola transazione, che si apre con begin read only, imposta app.shop_id con l'id del
//   negozio come parametro, legge subscriptions e si chiude con commit.

const state = vi.hoisted(() => ({ pool: undefined as unknown }));
vi.mock('@/server/db/client', () => ({ getPool: () => state.pool }));
// withShop vera, osservata: la spia chiama quella di context.ts, che lavora sul pool finto di getPool.
vi.mock('@/server/db/context', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/db/context')>();
  return { ...actual, withShop: vi.fn(actual.withShop) };
});

const SHOP = '0195f3c1-7a2b-7c3d-8e4f-5a6b7c8d9e0f';
const EMAIL = 'anna.bianchi@example.com';
const HOST = '203.0.113.7';

afterEach(() => {
  state.pool = undefined;
  vi.clearAllMocks();
});

interface Recorded {
  text: string;
  params: unknown[];
}

/** Il DatabaseError di pg: messaggio di PostgreSQL, codice SQLSTATE, gravità e campi separati. */
function pgError(code: string, message: string, fields: Record<string, string> = {}): Error {
  return Object.assign(new DatabaseError(message, 0, 'error'), { severity: 'ERROR', code, ...fields });
}

/** Il tag con cui PostgreSQL risponde: BEGIN, SET, COMMIT o ROLLBACK per le istruzioni di transazione, se no SELECT. */
function tagOf(text: string): string {
  const keyword = /^\s*(begin|set|commit|rollback)\b/i.exec(text)?.[1];
  return keyword === undefined ? 'SELECT' : keyword.toUpperCase();
}

const isPurgeShop = (text: string) => /\bpurge_shop\(/.test(text);
const isBegin = (text: string) => /^begin$/i.test(text.trim());
const isRollback = (text: string) => /^rollback$/i.test(text.trim());
const isCommit = (text: string) => /^commit$/i.test(text.trim());

/**
 * Un client finto che è un EventEmitter vero, come quello di pg: senza ascoltatori `emit('error')` lancia. Registra
 * testo e parametri di ogni istruzione, anche di quelle che drizzle manda come oggetto { text } (withShop). `respond`
 * può sollevare un errore o restituire un risultato; se restituisce undefined la risposta è quella normale, senza
 * righe.
 */
function emitterClient(respond: (text: string, emitter: EventEmitter) => unknown = () => undefined) {
  const emitter = new EventEmitter();
  const recorded: Recorded[] = [];
  const client = Object.assign(emitter, {
    query: vi.fn(async (config: string | { text: string }, params?: unknown[]) => {
      const text = typeof config === 'string' ? config : config.text;
      recorded.push({ text, params: params ?? [] });
      const custom = await respond(text, emitter);
      return custom ?? { rows: [], rowCount: 0, command: tagOf(text), fields: [] };
    }),
    release: vi.fn(),
    getTransactionStatus: vi.fn(() => 'I'),
  });
  return { client, recorded, texts: () => recorded.map(({ text }) => text) };
}

/**
 * Un client il cui socket fallisce all'istruzione `at`, come in pg 8.23.1: emette 'error' due volte, con l'errore del
 * socket e poi, alla chiusura, con «Connection terminated unexpectedly», rifiuta quell'istruzione con l'errore del
 * socket e ogni istruzione dopo con «not queryable». Con `refusal`, purge_shop rifiuta prima con quell'errore.
 * `threw()` è vero se un emit ha lanciato, cioè se un evento non aveva ascoltatori: nel worker, il processo terminato.
 */
function droppingClient(at: (text: string) => boolean, refusal?: Error) {
  const socket = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET', errno: -104, syscall: 'read' });
  let dropped = false;
  let threw = false;
  const { client, texts } = emitterClient((text, emitter) => {
    if (dropped) throw new Error('Client has encountered a connection error and is not queryable');
    if (refusal !== undefined && isPurgeShop(text)) throw refusal;
    if (!at(text)) return undefined;
    dropped = true;
    for (const event of [socket, new Error('Connection terminated unexpectedly')]) {
      try {
        emitter.emit('error', event);
      } catch {
        threw = true;
      }
    }
    throw socket;
  });
  return { client, texts, socket, threw: () => threw };
}

async function errorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('la promessa doveva fallire');
}

/** La connessione si è distrutta: release una sola volta, con un errore (pg-pool la chiude invece di riusarla). */
function expectDiscarded(release: ReturnType<typeof vi.fn>): void {
  expect(release).toHaveBeenCalledOnce();
  expect(release.mock.calls[0]?.[0]).toBeInstanceOf(Error);
}

/** La connessione è tornata al pool: release una sola volta, senza errore. */
function expectReturned(release: ReturnType<typeof vi.fn>): void {
  expect(release).toHaveBeenCalledOnce();
  expect(release.mock.calls[0]?.[0]).toBeFalsy();
}

describe('purgeShop: la connessione presa dal pool (BIL-013)', () => {
  it('BIL-013: l’evento error della connessione durante purge_shop non termina il processo: purgeShop rifiuta con l’errore della connessione, la connessione si distrugge e non resta l’ascoltatore', async () => {
    const lost = new Error('Connection terminated unexpectedly');
    const notQueryable = new Error('Client has encountered a connection error and is not queryable');
    let threw = false;
    const { client } = emitterClient((text, emitter) => {
      if (isPurgeShop(text)) {
        try {
          emitter.emit('error', lost);
        } catch {
          threw = true;
        }
        throw lost;
      }
      if (isRollback(text)) throw notQueryable;
      return undefined;
    });
    state.pool = { connect: vi.fn(async () => client) };
    const { purgeShop } = await import('@/server/db/shop-purge');

    const error = await errorOf(purgeShop(SHOP));
    expect(threw).toBe(false);
    // toDbError lascia passare invariato un errore senza codice SQLSTATE.
    expect(error).toBe(lost);
    expectDiscarded(client.release);
    expect(client.listenerCount('error')).toBe(0);
  });

  it('BIL-013: l’evento error della connessione mentre purgeShop la tiene la distrugge anche se le istruzioni dopo rispondono, senza terminare il processo e senza lasciare l’ascoltatore', async () => {
    let threw = false;
    const { client } = emitterClient((text, emitter) => {
      if (isPurgeShop(text)) {
        try {
          emitter.emit('error', new Error('Connection terminated unexpectedly'));
        } catch {
          threw = true;
        }
      }
      return undefined;
    });
    state.pool = { connect: vi.fn(async () => client) };
    const { purgeShop } = await import('@/server/db/shop-purge');

    await purgeShop(SHOP);
    expect(threw).toBe(false);
    expectDiscarded(client.release);
    expect(client.listenerCount('error')).toBe(0);
  });

  it.each<{ label: string; at: (text: string) => boolean }>([
    { label: 'il BEGIN', at: isBegin },
    { label: 'purge_shop', at: isPurgeShop },
    { label: 'il COMMIT', at: isCommit },
  ])(
    'BIL-013: la connessione che cade durante $label, con i due eventi error di pg (l’errore del socket, poi la fine della connessione), non termina il processo: purgeShop rifiuta con l’errore del socket, la connessione si distrugge e non resta l’ascoltatore',
    async ({ at }) => {
      const { client, texts, socket, threw } = droppingClient(at);
      state.pool = { connect: vi.fn(async () => client) };
      const { purgeShop } = await import('@/server/db/shop-purge');

      const error = await errorOf(purgeShop(SHOP));
      expect(texts().filter(at), 'la connessione cade proprio lì').toHaveLength(1);
      expect(threw()).toBe(false);
      // L'errore del socket ha un code che non è un SQLSTATE: toDbError lo lascia passare invariato.
      expect(error).toBe(socket);
      expectDiscarded(client.release);
      expect(client.listenerCount('error')).toBe(0);
    },
  );

  it('BIL-013: la connessione che cade durante il ROLLBACK dopo un errore di purge_shop (55P03, blocco non ottenuto), con i due eventi error di pg, non termina il processo: esce l’errore di purge_shop come DbError, la connessione si distrugge e non resta l’ascoltatore', async () => {
    const { client, texts, threw } = droppingClient(
      isRollback,
      pgError('55P03', 'canceling statement due to lock timeout'),
    );
    state.pool = { connect: vi.fn(async () => client) };
    const { purgeShop } = await import('@/server/db/shop-purge');

    const error = await errorOf(purgeShop(SHOP));
    expect(texts().filter(isRollback), 'la connessione cade proprio lì').toHaveLength(1);
    expect(threw()).toBe(false);
    expect(error).toBeInstanceOf(DbError);
    expect(error).toMatchObject({ code: '55P03' });
    expectDiscarded(client.release);
    expect(client.listenerCount('error')).toBe(0);
  });

  it('BIL-013: se il ROLLBACK dopo un errore di purge_shop non riesce la connessione si distrugge, ed esce l’errore di purge_shop come DbError', async () => {
    const canceled = pgError('57014', 'canceling statement due to statement timeout');
    const { client } = emitterClient((text) => {
      if (isPurgeShop(text)) throw canceled;
      if (isRollback(text)) throw new Error('Connection terminated unexpectedly');
      return undefined;
    });
    state.pool = { connect: vi.fn(async () => client) };
    const { purgeShop } = await import('@/server/db/shop-purge');

    const error = await errorOf(purgeShop(SHOP));
    expect(error).toBeInstanceOf(DbError);
    expect(error).toMatchObject({ code: '57014' });
    expectDiscarded(client.release);
    expect(client.listenerCount('error')).toBe(0);
  });

  it('BIL-013 00§4.2: un errore di purge_shop esce come DbError con il solo codice, dopo il ROLLBACK e senza COMMIT, e la connessione torna al pool', async () => {
    const refused = pgError('55000', 'purge_shop: negozio non cancellabile', {
      detail: `Titolare ${EMAIL}.`,
      hint: EMAIL,
      where: `PL/pgSQL function public.purge_shop(uuid) line 12 at RAISE (${EMAIL})`,
    });
    const { client, texts } = emitterClient((text) => {
      if (isPurgeShop(text)) throw refused;
      return undefined;
    });
    state.pool = { connect: vi.fn(async () => client) };
    const { purgeShop } = await import('@/server/db/shop-purge');

    const error = await errorOf(purgeShop(SHOP));
    expect(error).toBeInstanceOf(DbError);
    expect(error).toMatchObject({ code: '55000' });
    expect(inspect(error, { depth: null })).not.toContain(EMAIL);
    expect(texts().at(-1)).toMatch(/^rollback$/i);
    expect(texts().filter(isCommit)).toEqual([]);
    expectReturned(client.release);
    expect(client.listenerCount('error')).toBe(0);
  });

  it('BIL-013: dopo un purgeShop riuscito (purge_shop con l’id del negozio come parametro, poi COMMIT) la connessione torna al pool senza l’ascoltatore di error', async () => {
    const { client, recorded, texts } = emitterClient();
    state.pool = { connect: vi.fn(async () => client) };
    const { purgeShop } = await import('@/server/db/shop-purge');

    await purgeShop(SHOP);
    expect(recorded.filter(({ text }) => isPurgeShop(text)).map(({ params }) => params)).toEqual([[SHOP]]);
    expect(texts().at(-1)).toMatch(/^commit$/i);
    expectReturned(client.release);
    expect(client.listenerCount('error')).toBe(0);
  });
});

describe('errori del database come DbError (BIL-013; 00 §4.2)', () => {
  it('BIL-013 00§4.2: shopsToPurge fa uscire un errore di pg come DbError con il codice, senza detail, hint né where', async () => {
    const refused = pgError('22023', 'shops_to_purge: p_notice_days deve essere almeno 1', {
      detail: `negozio di ${EMAIL}`,
      hint: EMAIL,
      where: `PL/pgSQL function public.shops_to_purge(integer) line 5 at RAISE (${EMAIL})`,
    });
    const query = vi.fn(async () => {
      throw refused;
    });
    state.pool = { query };
    const { shopsToPurge } = await import('@/server/db/shop-purge');

    const error = await errorOf(shopsToPurge(3));
    expect(query).toHaveBeenCalledOnce();
    expect(error).toBeInstanceOf(DbError);
    expect(error).toMatchObject({ code: '22023' });
    expect(inspect(error, { depth: null })).not.toContain(EMAIL);
  });

  it('BIL-013 00§4.2: releasePurgeNotice fa uscire un errore di pg come DbError, senza il valore che PostgreSQL scrive nel messaggio di 22P02', async () => {
    const invalid = pgError('22P02', `invalid input syntax for type uuid: "${EMAIL}"`);
    const query = vi.fn(async () => {
      throw invalid;
    });
    state.pool = { query };
    const { releasePurgeNotice } = await import('@/server/db/shop-purge');

    const error = await errorOf(releasePurgeNotice(EMAIL));
    expect(query).toHaveBeenCalledOnce();
    expect(error).toBeInstanceOf(DbError);
    expect(error).toMatchObject({ code: '22P02' });
    expect(inspect(error, { depth: null })).not.toContain(EMAIL);
  });

  it('BIL-013 00§4.2: un errore di pg nel prendere la connessione esce da purgeShop come DbError con il codice, senza il valore che PostgreSQL scrive nel messaggio', async () => {
    const failures: [code: string, message: string][] = [
      ['53300', 'sorry, too many clients already'],
      ['28000', `no pg_hba.conf entry for host "${HOST}", user "app_worker", database "app", no encryption`],
    ];
    for (const [code, message] of failures) {
      const connect = vi.fn(async () => {
        throw pgError(code, message, { severity: 'FATAL' });
      });
      state.pool = { connect };
      const { purgeShop } = await import('@/server/db/shop-purge');

      const error = await errorOf(purgeShop(SHOP));
      expect(connect, code).toHaveBeenCalledOnce();
      expect(error, code).toBeInstanceOf(DbError);
      expect(error, code).toMatchObject({ code });
      expect(inspect(error, { depth: null }), code).not.toContain(HOST);
    }
  });
});

describe('shopSubscriptionForPurge (BIL-013; decisione 4)', () => {
  it('BIL-013: shopSubscriptionForPurge legge in sola lettura, come lavoro di sistema nel contesto del negozio: withShop una volta con l’id del negozio, userId null, actor system e readOnly true, e una sola transazione, aperta con begin read only e chiusa con commit (decisione 4)', async () => {
    const { client, recorded, texts } = emitterClient();
    state.pool = { connect: vi.fn(async () => client) };
    const context = await import('@/server/db/context');
    const { shopSubscriptionForPurge } = await import('@/server/db/shop-purge');

    expect(await shopSubscriptionForPurge(SHOP)).toBeNull();
    expect(context.withShop).toHaveBeenCalledOnce();
    expect(context.withShop).toHaveBeenCalledWith(
      { shopId: SHOP, userId: null, actor: 'system', readOnly: true },
      expect.any(Function),
    );
    expect(texts()[0]).toBe('begin read only');
    expect(texts().at(-1)).toBe('commit');
    expect(texts().filter((text) => /^(begin|commit|rollback)\b/i.test(text))).toHaveLength(2);
    const setContext = recorded.find(({ text }) => /set_config\(\s*'app\.shop_id'/.test(text));
    expect(setContext?.params).toContain(SHOP);
    expect(texts().some((text) => /\bpublic\.subscriptions\b/.test(text))).toBe(true);
  });
});
