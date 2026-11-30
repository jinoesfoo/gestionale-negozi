import { describe, expect, it } from 'vitest';
import { beforeSessionCreate, checkSessionPolicy } from '@/server/auth/session-policy';

// Plugin sessionPolicy (03 §Plugin `sessionPolicy`, ACC-007; ACC-T01). checkSessionPolicy(session, now) è una funzione
// pura: la durata delle sessioni dipende dal tipo, con `now` passato dal test e senza guardare la scadenza registrata da
// Better Auth (expiresAt). beforeSessionCreate è l'hook databaseHooks.session.create.before: senza il contesto di un
// endpoint lancia (nessuna sessione della fase 0 nasce fuori da un endpoint; fuori da un endpoint il contesto vale
// undefined, non null), su /sign-in/email scrive kind, originHost (dall'header Host), rememberMe (da expiresAt: più di
// metà di session.expiresIn), authenticatedAt, fromInvite e factorEnrollUntil senza copiare nulla dalla sessione del
// contesto, e in ACC-T01 rifiuta ogni altro percorso (gli altri li aggiungono ACC-T03, ACC-T06 e ADM-T01).

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = new Date('2026-11-30T12:00:00.000Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const ahead = (ms: number) => new Date(NOW.getTime() + ms);

type PolicySession = Parameters<typeof checkSessionPolicy>[0];

/** Una sessione per la tabella di casi; expiresAt c'è sempre, lontana, per provare che non conta. */
function session(fields: Partial<PolicySession> & Pick<PolicySession, 'kind' | 'rememberMe'>): PolicySession {
  const value = {
    authenticatedAt: ago(MINUTE),
    lastActivityAt: ago(10 * SECOND),
    expiresAt: ahead(30 * DAY),
    ...fields,
  };
  return value as PolicySession;
}

interface PolicyCase {
  label: string;
  session: PolicySession;
  outcome: 'ok' | 'expired';
  touchActivity: boolean;
}

const CASES: PolicyCase[] = [
  {
    label: 'senza ricordami, login di 11 ore e 59 minuti fa, attività recente: valida, attività non da aggiornare',
    session: session({ kind: 'password', rememberMe: false, authenticatedAt: ago(11 * HOUR + 59 * MINUTE) }),
    outcome: 'ok',
    touchActivity: false,
  },
  {
    label: 'senza ricordami, login di 12 ore e 1 minuto fa, scadenza di Better Auth fra 12 ore: scaduta',
    session: session({
      kind: 'password',
      rememberMe: false,
      authenticatedAt: ago(12 * HOUR + MINUTE),
      expiresAt: ahead(12 * HOUR),
    }),
    outcome: 'expired',
    touchActivity: false,
  },
  {
    label: "senza ricordami, login di 12 ore e 1 minuto fa, attività di adesso: l'attività non allunga, scaduta",
    session: session({
      kind: 'password',
      rememberMe: false,
      authenticatedAt: ago(12 * HOUR + MINUTE),
      lastActivityAt: NOW,
    }),
    outcome: 'expired',
    touchActivity: false,
  },
  {
    label: 'senza ricordami, passkey con login di 12 ore e 1 minuto fa: scaduta come la password',
    session: session({ kind: 'passkey', rememberMe: false, authenticatedAt: ago(12 * HOUR + MINUTE) }),
    outcome: 'expired',
    touchActivity: false,
  },
  {
    label:
      'senza ricordami, password_totp con login di 11 ore fa e attività di 2 minuti fa: valida, attività da aggiornare',
    session: session({
      kind: 'password_totp',
      rememberMe: false,
      authenticatedAt: ago(11 * HOUR),
      lastActivityAt: ago(2 * MINUTE),
    }),
    outcome: 'ok',
    touchActivity: true,
  },
  {
    label: 'con ricordami, login di 13 ore fa e attività di 2 minuti fa: le 12 ore non valgono, valida',
    session: session({
      kind: 'password',
      rememberMe: true,
      authenticatedAt: ago(13 * HOUR),
      lastActivityAt: ago(2 * MINUTE),
    }),
    outcome: 'ok',
    touchActivity: true,
  },
  {
    label: "con ricordami, login di 45 giorni fa e ultima attività di 29 giorni e 23 ore fa: conta l'attività, valida",
    session: session({
      kind: 'passkey',
      rememberMe: true,
      authenticatedAt: ago(45 * DAY),
      lastActivityAt: ago(29 * DAY + 23 * HOUR),
    }),
    outcome: 'ok',
    touchActivity: true,
  },
  {
    label: 'con ricordami, ultima attività di 30 giorni e 1 minuto fa: scaduta',
    session: session({
      kind: 'password',
      rememberMe: true,
      authenticatedAt: ago(40 * DAY),
      lastActivityAt: ago(30 * DAY + MINUTE),
    }),
    outcome: 'expired',
    touchActivity: false,
  },
  {
    label: 'attività di 59 secondi fa: non si aggiorna (al massimo una volta al minuto)',
    session: session({ kind: 'password', rememberMe: true, lastActivityAt: ago(59 * SECOND) }),
    outcome: 'ok',
    touchActivity: false,
  },
  {
    label: 'attività di 61 secondi fa: si aggiorna',
    session: session({ kind: 'password', rememberMe: true, lastActivityAt: ago(61 * SECOND) }),
    outcome: 'ok',
    touchActivity: true,
  },
  {
    label: 'enrollment con login di 29 minuti fa: valida',
    session: session({ kind: 'enrollment', rememberMe: false, authenticatedAt: ago(29 * MINUTE) }),
    outcome: 'ok',
    touchActivity: false,
  },
  {
    label: 'enrollment con login di 31 minuti fa, anche con ricordami e attività recente: scaduta',
    session: session({
      kind: 'enrollment',
      rememberMe: true,
      authenticatedAt: ago(31 * MINUTE),
      lastActivityAt: ago(5 * SECOND),
    }),
    outcome: 'expired',
    touchActivity: false,
  },
];

describe('checkSessionPolicy', () => {
  it.each(CASES)('ACC-007: $label', ({ session: value, outcome, touchActivity }) => {
    expect(checkSessionPolicy(value, NOW)).toEqual({ outcome, touchActivity });
  });

  it('ACC-007: la funzione è pura: lo stesso caso con lo stesso now dà la stessa decisione e non cambia la sessione', () => {
    const value = session({ kind: 'password', rememberMe: false, authenticatedAt: ago(12 * HOUR + MINUTE) });
    const copy = structuredClone(value);
    expect(checkSessionPolicy(value, NOW)).toEqual(checkSessionPolicy(value, NOW));
    expect(value).toEqual(copy);
  });
});

type HookSession = Parameters<typeof beforeSessionCreate>[0];
type HookContext = Parameters<typeof beforeSessionCreate>[1];

const USER_ID = 'utente-di-prova';

/** La sessione che Better Auth sta per scrivere, con la scadenza data. */
function pendingSession(expiresInMs: number, extra: Record<string, unknown> = {}): HookSession {
  const now = Date.now();
  return {
    userId: USER_ID,
    token: 'token-di-prova',
    expiresAt: new Date(now + expiresInMs),
    createdAt: new Date(now),
    updatedAt: new Date(now),
    ipAddress: '127.0.0.1',
    userAgent: 'prova',
    ...extra,
  } as unknown as HookSession;
}

/** Il contesto dell'endpoint, con le sole parti che l'hook legge. */
function endpointContext(path: string, host: string, current: unknown = null): HookContext {
  return {
    path,
    headers: new Headers({ host }),
    body: {},
    context: { session: current },
  } as unknown as HookContext;
}

/** Il campo `data` restituito dall'hook. */
async function hookData(session: HookSession, ctx: HookContext): Promise<Record<string, unknown>> {
  const result = (await beforeSessionCreate(session, ctx)) as unknown as { data?: Record<string, unknown> };
  expect(result, "l'hook restituisce { data }").toHaveProperty('data');
  return result.data ?? {};
}

describe('hook session.create.before', () => {
  it("ACC-007: senza il contesto di un endpoint (undefined, come restituisce Better Auth fuori da un endpoint) l'hook lancia un errore", async () => {
    await expect(beforeSessionCreate(pendingSession(30 * DAY), undefined as unknown as HookContext)).rejects.toThrow();
  });

  it("ACC-007: con il contesto null l'hook lancia un errore", async () => {
    await expect(beforeSessionCreate(pendingSession(30 * DAY), null as unknown as HookContext)).rejects.toThrow();
  });

  it('ACC-003 ACC-007: su /sign-in/email con ricordami (scadenza di 30 giorni) scrive kind password, originHost dall’header Host, rememberMe vero, authenticatedAt adesso, fromInvite e factorEnrollUntil nulli, e conserva i campi di Better Auth', async () => {
    const before = Date.now();
    const pending = pendingSession(30 * DAY);
    const data = await hookData(pending, endpointContext('/sign-in/email', 'app.localhost:3000'));
    const after = Date.now();
    expect(data).toMatchObject({
      userId: USER_ID,
      token: 'token-di-prova',
      expiresAt: (pending as unknown as { expiresAt: Date }).expiresAt,
      kind: 'password',
      originHost: 'app.localhost:3000',
      rememberMe: true,
      fromInvite: null,
      factorEnrollUntil: null,
    });
    expect(data.authenticatedAt).toBeInstanceOf(Date);
    const authenticatedAt = (data.authenticatedAt as Date).getTime();
    expect(authenticatedAt).toBeGreaterThanOrEqual(before);
    expect(authenticatedAt).toBeLessThanOrEqual(after);
  });

  it('ACC-007: su /sign-in/email senza ricordami (scadenza di 1 giorno, meno di metà di session.expiresIn) rememberMe è falso', async () => {
    const data = await hookData(pendingSession(DAY), endpointContext('/sign-in/email', 'app.localhost:3000'));
    expect(data).toMatchObject({ kind: 'password', rememberMe: false });
  });

  it("ACC-007: originHost è l'host della richiesta che ha creato la sessione, anche su admin", async () => {
    const data = await hookData(pendingSession(30 * DAY), endpointContext('/sign-in/email', 'admin.esempio.it'));
    expect(data).toMatchObject({ originHost: 'admin.esempio.it' });
  });

  it('ACC-003: un login con password da un browser che porta una sessione passkey dello stesso utente non copia nulla: kind password e authenticatedAt adesso', async () => {
    const old = new Date(Date.now() - 3 * DAY);
    const current = {
      session: { userId: USER_ID, kind: 'passkey', authenticatedAt: old, rememberMe: true, fromInvite: true },
      user: { id: USER_ID },
    };
    const before = Date.now();
    const data = await hookData(pendingSession(DAY), endpointContext('/sign-in/email', 'app.localhost:3000', current));
    expect(data).toMatchObject({ kind: 'password', rememberMe: false, fromInvite: null, factorEnrollUntil: null });
    expect((data.authenticatedAt as Date).getTime()).toBeGreaterThanOrEqual(before);
  });

  it("ACC-003: i valori già presenti nella sessione in creazione non sopravvivono: l'hook riscrive kind, originHost, authenticatedAt, fromInvite e factorEnrollUntil", async () => {
    const pending = pendingSession(30 * DAY, {
      kind: 'passkey',
      originHost: 'admin.localhost:3000',
      authenticatedAt: new Date('2000-01-01T00:00:00.000Z'),
      fromInvite: true,
      factorEnrollUntil: new Date('2099-01-01T00:00:00.000Z'),
    });
    const data = await hookData(pending, endpointContext('/sign-in/email', 'app.localhost:3000'));
    expect(data).toMatchObject({
      kind: 'password',
      originHost: 'app.localhost:3000',
      fromInvite: null,
      factorEnrollUntil: null,
    });
    expect((data.authenticatedAt as Date).getFullYear()).toBeGreaterThan(2000);
  });

  it.each(['/two-factor/verify-totp', '/passkey/verify-authentication', '/change-password', '/invites/accept'])(
    "ACC-003: in ACC-T01 l'hook rifiuta la creazione di una sessione su %s (i percorsi oltre il login con password arrivano nei compiti successivi)",
    async (path) => {
      await expect(
        beforeSessionCreate(pendingSession(30 * DAY), endpointContext(path, 'app.localhost:3000')),
      ).rejects.toThrow();
    },
  );
});
