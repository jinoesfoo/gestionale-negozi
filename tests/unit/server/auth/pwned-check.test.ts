import { runWithEndpointContext } from '@better-auth/core/context';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pwnedCheck } from '@/server/auth/pwned-check';
import { auditUser } from '@/server/db/platform-audit';

// La riga di registro si simula: i test unitari non hanno il database.
vi.mock('@/server/db/platform-audit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/db/platform-audit')>()),
  auditUser: vi.fn(async () => undefined),
}));

// Plugin del progetto pwnedCheck (03 ACC-002 e §Better Auth, «Plugin»; ACC-T03). Al posto di haveIBeenPwned() riavvolge
// ctx.password.hash: sui percorsi che impostano una password (/sign-up/email, /change-password, /reset-password,
// /invites/accept) chiama il controllo delle password trapelate (per default isPasswordCompromised di
// better-auth/plugins) con un timeout di 3 secondi. Password trapelata → 400 PASSWORD_COMPROMISED con un messaggio che
// chiede un'altra password, e la password non si cifra; servizio in errore o in ritardo → la password si accetta e
// l'hook annota soltanto ctx.context.pwnedCheckSkipped = true (la riga pwned_check_skipped la scrive l'hook dopo
// l'endpoint, solo se l'endpoint riesce: lo provano i test d'integrazione). Fuori da questi percorsi, e fuori da un
// endpoint, la cifratura è quella originale, senza controllo. Il controllo finto sostituisce il servizio.

interface PasswordContext {
  hash: (password: string) => Promise<string>;
  verify: (input: { hash: string; password: string }) => Promise<boolean>;
}

const originalHash = vi.fn(async (password: string) => `cifrata:${password}`);
const verify = vi.fn(async () => true);

/** Il ctx.password riavvolto dall'init del plugin. */
function wrappedPassword(check: (password: string) => Promise<boolean>, timeoutMs?: number): PasswordContext {
  const plugin = pwnedCheck(timeoutMs === undefined ? { isCompromised: check } : { isCompromised: check, timeoutMs });
  expect(plugin.id).toBe('pwned-check');
  const init = plugin.init as unknown as (ctx: unknown) => { context?: { password?: PasswordContext } };
  const result = init({ password: { hash: originalHash, verify, config: { minPasswordLength: 10 } } });
  const password = result.context?.password;
  expect(password, "l'init restituisce context.password").toBeDefined();
  return password!;
}

/** Il contesto di un endpoint, con il ctx.context su cui il plugin annota il salto (per difetto vuoto). */
function endpoint(path: string, context: Record<string, unknown> = {}) {
  return { path, context, headers: new Headers({ host: 'app.localhost:3000' }) };
}

async function hashOn(password: PasswordContext, path: string, value: string, context: Record<string, unknown> = {}) {
  const ctx = endpoint(path, context);
  const run = runWithEndpointContext as unknown as <T>(context: unknown, fn: () => Promise<T>) => Promise<T>;
  const outcome = await run(ctx, () => password.hash(value)).then(
    (hash) => ({ hash, error: undefined }),
    (error: unknown) => ({ hash: undefined, error }),
  );
  return { ...outcome, context: ctx.context };
}

afterEach(() => {
  vi.useRealTimers();
  originalHash.mockClear();
});

describe('pwnedCheck', () => {
  it('ACC-002: su /change-password una password trapelata è rifiutata con 400 PASSWORD_COMPROMISED, un messaggio che chiede un’altra password, e non viene cifrata', async () => {
    const check = vi.fn(async () => true);
    const { hash, error, context } = await hashOn(wrappedPassword(check), '/change-password', 'password1234');
    expect(hash).toBeUndefined();
    const { statusCode, body } = (error ?? {}) as { statusCode?: number; body?: { code?: string; message?: string } };
    expect(statusCode).toBe(400);
    expect(body?.code).toBe('PASSWORD_COMPROMISED');
    expect(body?.message).toMatch(/un'altra password|un’altra password/i);
    expect(check).toHaveBeenCalledWith('password1234');
    expect(originalHash).not.toHaveBeenCalled();
    expect(context.pwnedCheckSkipped).toBeUndefined();
  });

  it.each(['/sign-up/email', '/change-password', '/reset-password', '/invites/accept'])(
    'ACC-002: su %s una password non trapelata si cifra con la funzione originale e non annota nessun salto',
    async (path) => {
      const check = vi.fn(async () => false);
      const { hash, error, context } = await hashOn(wrappedPassword(check), path, 'una-password-lunga-e-nuova');
      expect(error).toBeUndefined();
      expect(hash).toBe('cifrata:una-password-lunga-e-nuova');
      expect(check).toHaveBeenCalledTimes(1);
      expect(context.pwnedCheckSkipped).toBeUndefined();
    },
  );

  it('ACC-002: con il servizio in errore la password è accettata e il salto è annotato su ctx.context', async () => {
    const check = vi.fn(async () => {
      throw new Error('servizio non raggiungibile');
    });
    const { hash, error, context } = await hashOn(wrappedPassword(check), '/reset-password', 'una-password-lunga');
    expect(error).toBeUndefined();
    expect(hash).toBe('cifrata:una-password-lunga');
    expect(context.pwnedCheckSkipped).toBe(true);
  });

  it('ACC-002: con il servizio che non risponde la password è accettata allo scadere del timeout di 3 secondi, non prima', async () => {
    vi.useFakeTimers();
    const check = vi.fn(() => new Promise<boolean>(() => undefined));
    const password = wrappedPassword(check);
    const ctx = endpoint('/change-password');
    const run = runWithEndpointContext as unknown as <T>(context: unknown, fn: () => Promise<T>) => Promise<T>;
    let settled: string | undefined;
    const pending = run(ctx, () => password.hash('una-password-lunga')).then((value) => {
      settled = value;
      return value;
    });
    await vi.advanceTimersByTimeAsync(2_999);
    expect(settled, 'prima dei 3 secondi la cifratura aspetta il servizio').toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toBe('cifrata:una-password-lunga');
    expect(ctx.context.pwnedCheckSkipped).toBe(true);
  });

  it('ACC-002: un controllo che risponde «trapelata» dopo il timeout non conta più: la password è già accettata', async () => {
    const check = vi.fn(() => new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 200)));
    const { hash, error, context } = await hashOn(wrappedPassword(check, 20), '/change-password', 'lenta-e-lunga');
    expect(error).toBeUndefined();
    expect(hash).toBe('cifrata:lenta-e-lunga');
    expect(context.pwnedCheckSkipped).toBe(true);
  });

  it.each(['/sign-in/email', '/two-factor/verify-totp', '/update-user'])(
    'ACC-002: su %s il controllo non si esegue (all’accesso la password è già impostata)',
    async (path) => {
      const check = vi.fn(async () => true);
      const { hash, error } = await hashOn(wrappedPassword(check), path, 'password1234');
      expect(error).toBeUndefined();
      expect(hash).toBe('cifrata:password1234');
      expect(check).not.toHaveBeenCalled();
    },
  );

  it('ACC-002: fuori da un endpoint di Better Auth la cifratura è quella originale, senza controllo', async () => {
    const check = vi.fn(async () => true);
    expect(await wrappedPassword(check).hash('password1234')).toBe('cifrata:password1234');
    expect(check).not.toHaveBeenCalled();
  });

  it('ACC-002: la verifica della password resta quella originale', () => {
    expect(wrappedPassword(vi.fn(async () => false)).verify).toBe(verify);
  });
});

// Nota (n) della quinta revisione di ACC-T03: su /reset-password l'autore della riga pwned_check_skipped è solo l'utente
// del token (pwnedCheckUserId, dalla riga di verification letta dall'hook prima dell'endpoint), mai l'utente di una
// sessione presente nella stessa richiesta; lo stesso su /invites/accept, con l'utente che il plugin invites salva in
// ctx.context.pwnedCheckUserId (ACC-T06). L'hook dopo l'endpoint si chiama come lo chiama Better Auth: con il percorso,
// il ctx.context dell'endpoint riuscito e gli header della richiesta.

/** Esegue l'hook di pwnedCheck dopo l'endpoint `path`, con il ctx.context dato. */
async function runAfterHook(path: string, context: Record<string, unknown>): Promise<void> {
  const hook = pwnedCheck({ isCompromised: async () => false }).hooks.after[0]!;
  expect(hook.matcher({ path } as Parameters<typeof hook.matcher>[0]), path).toBe(true);
  const handler = hook.handler as unknown as (ctx: unknown) => Promise<unknown>;
  await handler({ path, context, headers: new Headers({ host: 'app.localhost:3000', 'user-agent': 'Prova' }) });
}

/** La sessione di un utente come la mette getSessionFromCtx in ctx.context.session. */
const sessionOf = (userId: string) => ({ session: { id: `sessione-${userId}`, userId }, user: { id: userId } });

describe('pwnedCheck dopo l’endpoint', () => {
  afterEach(() => {
    vi.mocked(auditUser).mockClear();
  });

  it.each(['/reset-password', '/invites/accept'])(
    'ACC-002: su %s, con il salto annotato e la sessione di un altro utente nel contesto ma senza pwnedCheckUserId, non scrive nessuna riga',
    async (path) => {
      await runAfterHook(path, {
        pwnedCheckSkipped: true,
        session: sessionOf('utente-della-sessione'),
        returned: { status: true },
      });
      expect(auditUser).not.toHaveBeenCalled();
    },
  );

  it.each(['/reset-password', '/invites/accept'])(
    'ACC-002: su %s, con pwnedCheckUserId, scrive pwned_check_skipped per quell’utente anche con la sessione di un altro',
    async (path) => {
      await runAfterHook(path, {
        pwnedCheckSkipped: true,
        pwnedCheckUserId: 'utente-del-token',
        session: sessionOf('utente-della-sessione'),
        returned: { status: true },
      });
      expect(auditUser).toHaveBeenCalledTimes(1);
      expect(auditUser).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'utente-del-token',
          action: 'pwned_check_skipped',
          objectType: 'user',
          objectId: 'utente-del-token',
        }),
      );
    },
  );
});

// ACC-T04b (03 ACC-014, r. 113 e r. 183; nota (8) del piano): l'involucro dell'hash rilegge il blocco di
// admin:reset-2fa vicino alla scrittura della password nuova, dopo il controllo delle password trapelate e subito prima
// dell'hash: la riga account-reset-lock:<id> di verification, letta con ctx.context.internalAdapter.findVerificationValue,
// che restituisce anche le righe scadute (il blocco vale solo con value uguale all'id e expiresAt nel futuro). L'utente è
// quello del token su /reset-password (ctx.context.pwnedCheckUserId, mai la sessione della richiesta) e quello della
// sessione su /change-password (ctx.context.session.user.id). Con il blocco valido 409 ACCOUNT_RESET_IN_PROGRESS e
// nessun hash calcolato; senza blocco, o con una riga scaduta o di un altro utente, l'hash originale; una lettura non
// riuscita, o l'adattatore interno che manca, fermano la richiesta senza hash (il controllo fallisce chiuso, r. 113).
// Senza un utente noto, e sugli altri percorsi, il blocco non si legge. Il controllo finto delle password trapelate
// risponde «non trapelata».

const TOKEN_USER = 'utente-del-token';
const SESSION_USER = 'utente-della-sessione';
const NEW_PASSWORD = 'una-password-lunga-e-nuova';
const LOCK_PATHS = ['/reset-password', '/change-password'];

const lockIdentifier = (userId: string) => `account-reset-lock:${userId}`;

interface LockRow {
  id: string;
  identifier: string;
  value: string;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

/** La riga del blocco dell'utente: valida per 2 minuti, salvo i campi dati. */
function lockRow(userId: string, fields: Partial<LockRow> = {}): LockRow {
  const now = Date.now();
  return {
    id: `riga-del-blocco-${userId}`,
    identifier: lockIdentifier(userId),
    value: userId,
    expiresAt: new Date(now + 2 * 60 * 1000),
    createdAt: new Date(now - 10 * 1000),
    updatedAt: new Date(now - 10 * 1000),
    ...fields,
  };
}

/** findVerificationValue finto: le righe date per il loro identificatore, null per ogni altro. */
const lookupOf = (...rows: LockRow[]) =>
  vi.fn(async (identifier: string) => rows.find((row) => row.identifier === identifier) ?? null);

/** L'utente di cui il percorso legge il blocco. */
const lockUserOf = (path: string) => (path === '/reset-password' ? TOKEN_USER : SESSION_USER);

/**
 * Il ctx.context dell'endpoint con l'utente del percorso (pwnedCheckUserId su /reset-password, la sessione su
 * /change-password) e, se c'è, l'adattatore interno.
 */
function lockContext(path: string, internalAdapter?: unknown): Record<string, unknown> {
  const user = path === '/reset-password' ? { pwnedCheckUserId: TOKEN_USER } : { session: sessionOf(lockUserOf(path)) };
  return internalAdapter === undefined ? user : { ...user, internalAdapter };
}

/** Il primo ordine di chiamata di una funzione finta (vi.fn), per confrontare chi è stato chiamato prima. */
function firstCallOrder(fn: { mock: { invocationCallOrder: number[] } }): number {
  const [order] = fn.mock.invocationCallOrder;
  expect(order, 'la funzione è stata chiamata').toBeDefined();
  return order!;
}

const RESET_IN_PROGRESS = { statusCode: 409, body: { code: 'ACCOUNT_RESET_IN_PROGRESS' } };

describe('pwnedCheck e il blocco di admin:reset-2fa', () => {
  it.each(LOCK_PATHS)(
    'ACC-014: su %s, con la riga account-reset-lock: valida dell’utente, la password nuova è rifiutata con 409 ACCOUNT_RESET_IN_PROGRESS dopo il controllo delle password trapelate e prima dell’hash, che non si calcola',
    async (path) => {
      const check = vi.fn(async () => false);
      const lookup = lookupOf(lockRow(lockUserOf(path)));
      const { hash, error } = await hashOn(
        wrappedPassword(check),
        path,
        NEW_PASSWORD,
        lockContext(path, { findVerificationValue: lookup }),
      );
      expect(hash).toBeUndefined();
      expect(error).toMatchObject(RESET_IN_PROGRESS);
      expect(check).toHaveBeenCalledWith(NEW_PASSWORD);
      expect(lookup).toHaveBeenCalledWith(lockIdentifier(lockUserOf(path)));
      expect(firstCallOrder(check), 'prima il controllo delle password trapelate').toBeLessThan(firstCallOrder(lookup));
      expect(originalHash).not.toHaveBeenCalled();
    },
  );

  it.each(LOCK_PATHS)(
    'ACC-014: su %s, senza una riga del blocco, il blocco si legge con account-reset-lock:<id> dell’utente e la password si cifra con la funzione originale',
    async (path) => {
      const lookup = lookupOf();
      const { hash, error } = await hashOn(
        wrappedPassword(vi.fn(async () => false)),
        path,
        NEW_PASSWORD,
        lockContext(path, { findVerificationValue: lookup }),
      );
      expect(error).toBeUndefined();
      expect(hash).toBe(`cifrata:${NEW_PASSWORD}`);
      expect(lookup).toHaveBeenCalledWith(lockIdentifier(lockUserOf(path)));
    },
  );

  it.each(
    LOCK_PATHS.flatMap((path) => [
      { path, label: 'scaduta da 1 secondo', fields: { expiresAt: new Date(Date.now() - 1000) } },
      { path, label: 'con il value di un altro utente', fields: { value: 'un-altro-utente' } },
    ]),
  )(
    'ACC-014: su $path, una riga account-reset-lock: $label non ferma la password nuova, che si cifra con la funzione originale',
    async ({ path, fields }) => {
      const lookup = lookupOf(lockRow(lockUserOf(path), fields));
      const { hash, error } = await hashOn(
        wrappedPassword(vi.fn(async () => false)),
        path,
        NEW_PASSWORD,
        lockContext(path, { findVerificationValue: lookup }),
      );
      expect(error).toBeUndefined();
      expect(hash).toBe(`cifrata:${NEW_PASSWORD}`);
    },
  );

  it('ACC-014: su /reset-password il blocco letto è quello dell’utente del token, mai quello della sessione della richiesta', async () => {
    const lookup = lookupOf(lockRow(SESSION_USER));
    const { hash, error } = await hashOn(wrappedPassword(vi.fn(async () => false)), '/reset-password', NEW_PASSWORD, {
      pwnedCheckUserId: TOKEN_USER,
      session: sessionOf(SESSION_USER),
      internalAdapter: { findVerificationValue: lookup },
    });
    expect(error).toBeUndefined();
    expect(hash).toBe(`cifrata:${NEW_PASSWORD}`);
    expect(lookup).toHaveBeenCalledWith(lockIdentifier(TOKEN_USER));
    expect(lookup).not.toHaveBeenCalledWith(lockIdentifier(SESSION_USER));
  });

  it.each(LOCK_PATHS)(
    'ACC-014: su %s, se la lettura del blocco non riesce, o manca l’adattatore interno, la richiesta si ferma senza il 409 e la password non si cifra (il controllo fallisce chiuso)',
    async (path) => {
      const failing = vi.fn(async () => {
        throw new Error('verification non raggiungibile');
      });
      const failed = await hashOn(
        wrappedPassword(vi.fn(async () => false)),
        path,
        NEW_PASSWORD,
        lockContext(path, { findVerificationValue: failing }),
      );
      expect(failed.hash).toBeUndefined();
      expect(failed.error, 'la lettura non riuscita ferma la richiesta').toBeDefined();
      expect(failed.error).not.toMatchObject({ statusCode: 409 });
      expect(failed.error).not.toMatchObject({ body: { code: 'ACCOUNT_RESET_IN_PROGRESS' } });
      expect(failing).toHaveBeenCalledWith(lockIdentifier(lockUserOf(path)));

      const missing = await hashOn(wrappedPassword(vi.fn(async () => false)), path, NEW_PASSWORD, lockContext(path));
      expect(missing.hash).toBeUndefined();
      expect(missing.error, 'senza l’adattatore interno la richiesta si ferma').toBeDefined();
      expect(missing.error).not.toMatchObject({ statusCode: 409 });
      expect(missing.error).not.toMatchObject({ body: { code: 'ACCOUNT_RESET_IN_PROGRESS' } });
      expect(originalHash).not.toHaveBeenCalled();
    },
  );

  it.each(LOCK_PATHS)(
    'ACC-014: su %s, senza un utente noto (né pwnedCheckUserId né una sessione) il blocco non si legge e la password si cifra',
    async (path) => {
      const lookup = lookupOf(lockRow(TOKEN_USER), lockRow(SESSION_USER));
      const { hash, error } = await hashOn(wrappedPassword(vi.fn(async () => false)), path, NEW_PASSWORD, {
        internalAdapter: { findVerificationValue: lookup },
      });
      expect(error).toBeUndefined();
      expect(hash).toBe(`cifrata:${NEW_PASSWORD}`);
      expect(lookup).not.toHaveBeenCalled();
    },
  );

  it.each(['/sign-up/email', '/invites/accept', '/sign-in/email'])(
    'ACC-014: su %s il blocco non si legge, anche con un utente bloccato nel contesto',
    async (path) => {
      const lookup = lookupOf(lockRow(TOKEN_USER), lockRow(SESSION_USER));
      const { hash, error } = await hashOn(wrappedPassword(vi.fn(async () => false)), path, NEW_PASSWORD, {
        pwnedCheckUserId: TOKEN_USER,
        session: sessionOf(SESSION_USER),
        internalAdapter: { findVerificationValue: lookup },
      });
      expect(error).toBeUndefined();
      expect(hash).toBe(`cifrata:${NEW_PASSWORD}`);
      expect(lookup).not.toHaveBeenCalled();
    },
  );
});
