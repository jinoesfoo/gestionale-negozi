import { describe, expect, it } from 'vitest';
import { publicSessionList } from '@/server/auth/session-policy';

// Il filtro della risposta di /list-sessions (03 ACC-006, r. 34 e r. 35; §`sessionPolicy`, r. 116; nota (3) del piano
// di ACC-T04b). Un hooks.after di sessionPolicy su /list-sessions sostituisce la risposta con publicSessionList(sessioni,
// adesso), una funzione pura esportata da src/server/auth/session-policy.ts: le stesse sessioni, nello stesso ordine,
// ciascuna senza il campo `token` (la credenziale del cookie: esposta al JavaScript della pagina, un errore di script
// su app porterebbe via i token delle altre sessioni dell'utente) e con tutti gli altri campi così come sono, meno le
// sessioni che checkSessionPolicy(sessione, adesso) dà per scadute (ACC-007: senza «ricordami» oltre 12 ore dal login,
// con «ricordami» oltre 30 giorni dall'ultima attività, enrollment oltre 30 minuti, kind sconosciuto), che Better Auth
// elencherebbe ancora perché guarda solo il suo expiresAt. Le sessioni nate su admin restano nell'elenco (la pagina le
// indica come «pannello di amministrazione»). Nessuna scrittura: le sessioni scadute restano nel database finché
// qualcuno le usa o /revoke-other-sessions le chiude (lo provano i test d'integrazione). Le sessioni arrivano come
// dentro l'hook, con tutti i campi della riga e le date come Date; `now` lo passa il test, lontano dall'ora vera, così
// un filtro con l'ora vera non passa (00 §5).

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = new Date('2026-11-30T12:00:00.000Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const ahead = (ms: number) => new Date(NOW.getTime() + ms);

const USER_ID = 'utente-di-prova';
const APP_HOST = 'app.localhost:3000';
const ADMIN_HOST = 'admin.localhost:3000';
const CHROME_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** Una riga di session come la elenca /list-sessions dentro l'hook: campi di Better Auth e del progetto, con il token. */
interface ListedSession {
  id: string;
  token: string;
  userId: string;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
  ipAddress: string | null;
  userAgent: string | null;
  kind: string;
  originHost: string;
  rememberMe: boolean;
  authenticatedAt: Date;
  lastActivityAt: Date;
  passkeyId: string | null;
  fromInvite: boolean | null;
  factorEnrollUntil: Date | null;
}

/** Una sessione valida per ACC-007 (passkey con «ricordami», attività di 1 minuto fa), con i campi dati. */
function listed(id: string, fields: Partial<ListedSession> = {}): ListedSession {
  return {
    id,
    token: `token-segreto-${id}`,
    userId: USER_ID,
    expiresAt: ahead(20 * DAY),
    createdAt: ago(2 * HOUR),
    updatedAt: ago(MINUTE),
    ipAddress: '203.0.113.7',
    userAgent: CHROME_WINDOWS,
    kind: 'passkey',
    originHost: APP_HOST,
    rememberMe: true,
    authenticatedAt: ago(2 * HOUR),
    lastActivityAt: ago(MINUTE),
    passkeyId: `passkey-${id}`,
    fromInvite: null,
    factorEnrollUntil: null,
    ...fields,
  };
}

/** La sessione come deve uscire dal filtro: tutti i campi tranne `token`. */
function withoutToken(session: ListedSession): Omit<ListedSession, 'token'> {
  const copy: Partial<ListedSession> = { ...session };
  delete copy.token;
  return copy as Omit<ListedSession, 'token'>;
}

type ListInput = Parameters<typeof publicSessionList>[0];

/** Il risultato del filtro, letto come un elenco di oggetti. */
function filtered(sessions: ListedSession[], now: Date = NOW): Record<string, unknown>[] {
  const result: unknown = publicSessionList(sessions as unknown as ListInput, now);
  expect(Array.isArray(result), 'il filtro restituisce un elenco').toBe(true);
  return result as Record<string, unknown>[];
}

const ids = (sessions: Record<string, unknown>[]) => sessions.map((session) => session.id);

// Sessioni valide per ACC-007 a NOW.
const CURRENT = listed('corrente');
const REMEMBERED_25_HOURS = listed('ricordami-25-ore', {
  kind: 'password',
  createdAt: ago(25 * HOUR),
  authenticatedAt: ago(25 * HOUR),
  lastActivityAt: ago(3 * MINUTE),
  passkeyId: null,
});
const ADMIN_PANEL = listed('pannello', {
  originHost: ADMIN_HOST,
  rememberMe: false,
  authenticatedAt: ago(HOUR),
  createdAt: ago(HOUR),
  expiresAt: ahead(29 * DAY),
});
const WITHOUT_REMEMBER_11_HOURS = listed('senza-ricordami-11-ore', {
  kind: 'password_totp',
  rememberMe: false,
  createdAt: ago(11 * HOUR),
  authenticatedAt: ago(11 * HOUR),
  expiresAt: ahead(13 * HOUR),
  passkeyId: null,
});
const ENROLLMENT_20_MINUTES = listed('enrollment-20-minuti', {
  kind: 'enrollment',
  originHost: ADMIN_HOST,
  rememberMe: false,
  createdAt: ago(20 * MINUTE),
  authenticatedAt: ago(20 * MINUTE),
  passkeyId: null,
});

// Sessioni scadute per ACC-007 a NOW, con lo expiresAt di Better Auth ancora nel futuro.
const WITHOUT_REMEMBER_13_HOURS = listed('senza-ricordami-13-ore', {
  kind: 'password',
  rememberMe: false,
  createdAt: ago(13 * HOUR),
  authenticatedAt: ago(13 * HOUR),
  lastActivityAt: ago(MINUTE),
  expiresAt: ahead(11 * HOUR),
  passkeyId: null,
});
const IDLE_31_DAYS = listed('ricordami-inattiva-31-giorni', {
  createdAt: ago(40 * DAY),
  authenticatedAt: ago(40 * DAY),
  lastActivityAt: ago(31 * DAY),
  expiresAt: ahead(DAY),
});
const ENROLLMENT_31_MINUTES = listed('enrollment-31-minuti', {
  kind: 'enrollment',
  originHost: ADMIN_HOST,
  rememberMe: false,
  createdAt: ago(31 * MINUTE),
  authenticatedAt: ago(31 * MINUTE),
  lastActivityAt: ago(MINUTE),
  passkeyId: null,
});
const UNKNOWN_KIND = listed('kind-sconosciuto', { kind: 'magic' });

describe('publicSessionList', () => {
  it('ACC-006: toglie il campo token da ogni sessione e conserva tutti gli altri campi così come sono', () => {
    const sessions = [CURRENT, REMEMBERED_25_HOURS, ADMIN_PANEL];
    const result = filtered(sessions);
    expect(result).toStrictEqual(sessions.map(withoutToken));
    for (const session of result) expect(Object.keys(session), String(session.id)).not.toContain('token');
    const json = JSON.stringify(result);
    for (const session of sessions) expect(json).not.toContain(session.token);
  });

  it('ACC-006: conserva l’ordine dell’elenco di Better Auth, qualunque sia', () => {
    expect(ids(filtered([ADMIN_PANEL, CURRENT, REMEMBERED_25_HOURS]))).toEqual([
      'pannello',
      'corrente',
      'ricordami-25-ore',
    ]);
    expect(ids(filtered([REMEMBERED_25_HOURS, ADMIN_PANEL, CURRENT]))).toEqual([
      'ricordami-25-ore',
      'pannello',
      'corrente',
    ]);
  });

  it.each([
    ['senza «ricordami», con il login di 13 ore fa e l’attività di 1 minuto fa', WITHOUT_REMEMBER_13_HOURS],
    ['con «ricordami», con l’ultima attività di 31 giorni fa', IDLE_31_DAYS],
    ['enrollment, con il login di 31 minuti fa', ENROLLMENT_31_MINUTES],
    ['con un kind sconosciuto', UNKNOWN_KIND],
  ])(
    'ACC-006 ACC-007: una sessione %s, scaduta per ACC-007 ma con lo expiresAt di Better Auth nel futuro, non è elencata',
    (_label, expired) => {
      const result = filtered([CURRENT, expired, ADMIN_PANEL]);
      expect(ids(result)).toEqual(['corrente', 'pannello']);
      expect(JSON.stringify(result)).not.toContain(expired.id);
    },
  );

  it('ACC-006 ACC-007: in un elenco misto restano, nel loro ordine e senza token, le sole sessioni valide per ACC-007', () => {
    const sessions = [
      WITHOUT_REMEMBER_13_HOURS,
      CURRENT,
      IDLE_31_DAYS,
      REMEMBERED_25_HOURS,
      ENROLLMENT_31_MINUTES,
      WITHOUT_REMEMBER_11_HOURS,
      UNKNOWN_KIND,
      ENROLLMENT_20_MINUTES,
      ADMIN_PANEL,
    ];
    expect(filtered(sessions)).toStrictEqual(
      [CURRENT, REMEMBERED_25_HOURS, WITHOUT_REMEMBER_11_HOURS, ENROLLMENT_20_MINUTES, ADMIN_PANEL].map(withoutToken),
    );
  });

  it('ACC-006: una sessione «ricordami» con il login di 25 ore fa e attività recente resta nell’elenco (nessuna sessione recente richiesta)', () => {
    expect(filtered([REMEMBERED_25_HOURS])).toStrictEqual([withoutToken(REMEMBERED_25_HOURS)]);
  });

  it('ACC-006: le sessioni nate su admin, anche la sessione enrollment ancora valida, restano nell’elenco con il loro originHost', () => {
    const result = filtered([ADMIN_PANEL, ENROLLMENT_20_MINUTES]);
    expect(result).toStrictEqual([withoutToken(ADMIN_PANEL), withoutToken(ENROLLMENT_20_MINUTES)]);
    expect(result.map((session) => session.originHost)).toEqual([ADMIN_HOST, ADMIN_HOST]);
  });

  it('ACC-006 ACC-007: la scadenza si valuta con l’ora passata: la sessione senza «ricordami» di 11 ore c’è adesso e non c’è più 2 ore dopo', () => {
    const sessions = [CURRENT, WITHOUT_REMEMBER_11_HOURS];
    expect(ids(filtered(sessions, NOW))).toEqual(['corrente', 'senza-ricordami-11-ore']);
    expect(ids(filtered(sessions, new Date(NOW.getTime() + 2 * HOUR)))).toEqual(['corrente']);
  });

  it('ACC-006: un elenco vuoto resta vuoto', () => {
    expect(filtered([])).toEqual([]);
  });

  it('ACC-006: il filtro non cambia l’elenco ricevuto né le sue sessioni, che conservano il loro token', () => {
    const sessions = [CURRENT, WITHOUT_REMEMBER_13_HOURS, ADMIN_PANEL];
    const copy = structuredClone(sessions);
    filtered(sessions);
    expect(sessions).toStrictEqual(copy);
    for (const session of sessions) expect(session.token).toBe(`token-segreto-${session.id}`);
  });
});
