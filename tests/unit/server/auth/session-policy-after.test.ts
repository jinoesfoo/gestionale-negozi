import { afterEach, describe, expect, it, type Mock, vi } from 'vitest';
import { sessionPolicy } from '@/server/auth/session-policy';
import { deleteUnverifiedTwoFactor } from '@/server/db/auth-counters';
import { auditUser } from '@/server/db/platform-audit';
import { enqueueEmail } from '@/server/email/enqueue';
import { getAppBoss } from '@/server/jobs/app-boss';

// Le scritture del database e la coda si simulano: i test unitari non hanno il database.
vi.mock('@/server/db/platform-audit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/db/platform-audit')>()),
  auditUser: vi.fn(async () => undefined),
}));
vi.mock('@/server/db/auth-counters', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/db/auth-counters')>()),
  deleteUnverifiedTwoFactor: vi.fn(async () => undefined),
}));
vi.mock('@/server/email/enqueue', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/email/enqueue')>()),
  enqueueEmail: vi.fn(async () => 'lavoro-di-prova'),
}));
vi.mock('@/server/jobs/app-boss', () => ({
  getAppBoss: vi.fn(async () => ({})),
  stopAppBoss: vi.fn(async () => undefined),
}));

// L'hook di sessionPolicy dopo /passkey/verify-registration (03 ACC-008 e §Plugin `sessionPolicy`; OPS-020; 03, riga di
// ACC-T03, nota (s) della sesta revisione). La passkey è già salvata dall'endpoint: l'hook scrive prima la riga
// passkey_added e prova l'email, poi promuove sul posto la sessione (o chiude la sessione enrollment) e cancella le
// righe di twoFactor non verificate. Se una di queste due operazioni non riesce, la riga e l'email ci sono già; se non
// riesce la riga, la sessione password non è promossa e le righe non verificate restano (nota (i)), mentre la sessione
// enrollment si chiude comunque, perché l'area 07 la vuole chiusa a registrazione avvenuta. L'hook si chiama come lo
// chiama Better Auth: con il percorso, il ctx.context dell'endpoint riuscito e gli header della richiesta.

const PATH = '/passkey/verify-registration';
const PASSKEY_ID = 'passkey-nuova';
const TOKEN = 'token-della-sessione';
const USER = { id: 'utente-di-prova', email: 'utente-di-prova@prove.invalid' };
const FAILURE = 'guasto';
const AUDIT_DOWN = 'registro delle azioni non raggiungibile';

type AdapterMethod = Mock<(...args: unknown[]) => Promise<unknown>>;

interface Adapter {
  updateSession: AdapterMethod;
  deleteSession: AdapterMethod;
}

/** L'adattatore interno di Better Auth che l'hook usa: promozione e chiusura della sessione. */
function adapter(): Adapter {
  return {
    updateSession: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => null),
    deleteSession: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => undefined),
  };
}

/** Esegue l'hook dopo /passkey/verify-registration con una sessione del tipo dato. */
async function runAfterRegistration(kind: 'password' | 'enrollment', internalAdapter: Adapter): Promise<unknown> {
  const hook = sessionPolicy({ publicBaseDomain: 'localhost' }).hooks.after.find((candidate) =>
    candidate.matcher({ path: PATH } as Parameters<typeof candidate.matcher>[0]),
  );
  expect(hook, `un hook dopo ${PATH}`).toBeDefined();
  const handler = hook!.handler as unknown as (ctx: unknown) => Promise<unknown>;
  return handler({
    path: PATH,
    headers: new Headers({ host: 'app.localhost:3000', 'user-agent': 'Prova' }),
    context: {
      returned: { id: PASSKEY_ID },
      session: { session: { id: 'sessione-di-prova', token: TOKEN, userId: USER.id, kind }, user: USER },
      internalAdapter,
    },
  });
}

afterEach(() => {
  // mockReset toglie anche i rifiuti «una volta» non consumati e riporta vi.fn(impl) alla sua implementazione.
  vi.mocked(auditUser).mockReset();
  vi.mocked(deleteUnverifiedTwoFactor).mockReset();
  vi.mocked(enqueueEmail).mockReset();
  vi.mocked(getAppBoss).mockReset();
});

describe('hook dopo /passkey/verify-registration', () => {
  // `untouched`: il metodo che con quel tipo di sessione l'hook non chiama mai (una sessione password non si chiude,
  // una enrollment non si promuove).
  it.each([
    {
      failure: 'la promozione della sessione',
      kind: 'password' as const,
      untouched: 'deleteSession' as const,
      arm: (internalAdapter: Adapter) => internalAdapter.updateSession.mockRejectedValueOnce(new Error(FAILURE)),
    },
    {
      failure: 'la chiusura della sessione enrollment',
      kind: 'enrollment' as const,
      untouched: 'updateSession' as const,
      arm: (internalAdapter: Adapter) => internalAdapter.deleteSession.mockRejectedValueOnce(new Error(FAILURE)),
    },
    {
      failure: 'la pulizia delle righe non verificate',
      kind: 'password' as const,
      untouched: 'deleteSession' as const,
      arm: () => vi.mocked(deleteUnverifiedTwoFactor).mockRejectedValueOnce(new Error(FAILURE)),
    },
  ])(
    'ACC-008 OPS-020: se non riesce $failure, l’hook rifiuta ma passkey_added è già scritta e l’email accodata',
    async ({ kind, untouched, arm }) => {
      const internalAdapter = adapter();
      arm(internalAdapter);
      await expect(runAfterRegistration(kind, internalAdapter)).rejects.toThrow(FAILURE);
      expect(internalAdapter[untouched], `${untouched} con una sessione ${kind}`).not.toHaveBeenCalled();
      expect(auditUser).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: USER.id,
          action: 'passkey_added',
          objectType: 'passkey',
          objectId: PASSKEY_ID,
        }),
      );
      expect(enqueueEmail).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ to: USER.email, template: 'factor-added' }),
      );
    },
  );

  it('ACC-008 OPS-020: se non si scrive passkey_added, l’hook rifiuta, la sessione password non è promossa e le righe non verificate restano', async () => {
    const internalAdapter = adapter();
    vi.mocked(auditUser).mockRejectedValueOnce(new Error(AUDIT_DOWN));
    await expect(runAfterRegistration('password', internalAdapter)).rejects.toThrow(AUDIT_DOWN);
    expect(internalAdapter.updateSession, 'la sessione non è promossa').not.toHaveBeenCalled();
    expect(internalAdapter.deleteSession, 'la sessione password resta').not.toHaveBeenCalled();
    expect(deleteUnverifiedTwoFactor).not.toHaveBeenCalled();
    expect(enqueueEmail).not.toHaveBeenCalled();
  });

  it('ACC-008: se non si scrive passkey_added, la sessione enrollment si chiude lo stesso', async () => {
    const internalAdapter = adapter();
    vi.mocked(auditUser).mockRejectedValueOnce(new Error(AUDIT_DOWN));
    await expect(runAfterRegistration('enrollment', internalAdapter)).rejects.toThrow(AUDIT_DOWN);
    expect(internalAdapter.deleteSession).toHaveBeenCalledWith(TOKEN);
    expect(internalAdapter.updateSession, 'la sessione enrollment non si promuove').not.toHaveBeenCalled();
  });
});
