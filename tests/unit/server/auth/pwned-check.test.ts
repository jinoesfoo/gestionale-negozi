import { runWithEndpointContext } from '@better-auth/core/context';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pwnedCheck } from '@/server/auth/pwned-check';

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

/** Il contesto di un endpoint, con il ctx.context su cui il plugin annota il salto. */
function endpoint(path: string) {
  return { path, context: {} as Record<string, unknown>, headers: new Headers({ host: 'app.localhost:3000' }) };
}

async function hashOn(password: PasswordContext, path: string, value: string) {
  const ctx = endpoint(path);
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
