import {
  getAccessFallbackHTTPStatus,
  isHTTPAccessFallbackError,
} from 'next/dist/client/components/http-access-fallback/http-access-fallback';
import { getRedirectStatusCodeFromError, getURLFromRedirectError } from 'next/dist/client/components/redirect';
import { isRedirectError } from 'next/dist/client/components/redirect-error';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  type AdminAccessInput,
  type AdminDenial,
  adminDenialResponse,
  decideAdminAccess,
  throwAdminDenial,
} from '@/server/auth/admin-access';

// Le funzioni pure di requireAdmin (07 §Area e accesso, ADM-001, ADM-002, ADM-011; 03 ACC-003, ACC-007; ADM-T01, nota
// (7) del piano), in src/server/auth/admin-access.ts:
// - decideAdminAccess({ adminHost, session, nomination? }), nell'ordine di 07: (1) host diverso da admin → not_found;
//   (2) sessione assente o nata su un altro host (reason none o foreign) → not_found; (3) sessione scaduta per ACC-007
//   (reason expired) → expired, cioè il login; la sessione enrollment (reason enrollment, il 403 ENROLLMENT_SESSION
//   dell'hook) → passkey_required; (4) platform_admin_since nulla (o la nomina non letta) → not_found, come
//   is_platform_admin falso; poi kind diverso da passkey, passkeyId nullo, data della passkey mancante, uguale o
//   precedente alla nomina → passkey_required (una passkey registrata prima della nomina non basta); altrimenti ok.
//   `nomination` porta la data di nomina (platform_admin_since) e il createdAt della passkey indicata da passkeyId,
//   letta per id e utente (null se manca).
// - adminDenialResponse(denial) per i route handler: not_found ed expired → 404 { code: 'NOT_FOUND', message },
//   passkey_required → 403 { code: 'PASSKEY_REQUIRED', message }, con un messaggio italiano non vuoto.
// - throwAdminDenial(denial) per pagine e azioni server: notFound() (404), redirect('/accedi') (307), forbidden() (403),
//   con le funzioni vere di next/navigation (__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS impostata, come per throwDenial).
// In fase test il modulo src/server/auth/admin-access.ts non esiste: il file fallisce al caricamento.

const NOMINATED = new Date('2026-12-01T10:00:00.000Z');
const ms = (date: Date, delta: number) => new Date(date.getTime() + delta);
const MINUTE = 60_000;

const passkeySession = (passkeyId: string | null = 'pk-1') =>
  ({ ok: true, userId: 'admin-1', kind: 'passkey', passkeyId }) as const;

interface Case {
  label: string;
  input: AdminAccessInput;
  expected: 'ok' | AdminDenial;
}

const AFTER = { since: NOMINATED, passkeyCreatedAt: ms(NOMINATED, MINUTE) };

const CASES: Case[] = [
  // (1) host
  {
    label: 'host diverso da admin, con una sessione passkey valida di un amministratore',
    input: { adminHost: false, session: passkeySession(), nomination: AFTER },
    expected: 'not_found',
  },
  {
    label: 'host diverso da admin, senza sessione',
    input: { adminHost: false, session: { ok: false, reason: 'none' } },
    expected: 'not_found',
  },
  {
    label: 'host diverso da admin, sessione scaduta (non manda al login)',
    input: { adminHost: false, session: { ok: false, reason: 'expired' } },
    expected: 'not_found',
  },
  // (2) e (3) sessione
  {
    label: 'senza sessione',
    input: { adminHost: true, session: { ok: false, reason: 'none' } },
    expected: 'not_found',
  },
  {
    label: 'sessione nata su app copiata su admin',
    input: { adminHost: true, session: { ok: false, reason: 'foreign' } },
    expected: 'not_found',
  },
  {
    label: 'sessione scaduta per ACC-007',
    input: { adminHost: true, session: { ok: false, reason: 'expired' } },
    expected: 'expired',
  },
  {
    label: 'sessione enrollment (il 403 ENROLLMENT_SESSION dell’hook)',
    input: { adminHost: true, session: { ok: false, reason: 'enrollment' } },
    expected: 'passkey_required',
  },
  // (4) amministratore
  {
    label: 'utente non amministratore (platform_admin_since nulla) con una sessione passkey',
    input: {
      adminHost: true,
      session: passkeySession(),
      nomination: { since: null, passkeyCreatedAt: AFTER.passkeyCreatedAt },
    },
    expected: 'not_found',
  },
  {
    label: 'utente non amministratore con una sessione password',
    input: {
      adminHost: true,
      session: { ok: true, userId: 'utente-1', kind: 'password', passkeyId: null },
      nomination: { since: null, passkeyCreatedAt: null },
    },
    expected: 'not_found',
  },
  {
    label: 'sessione valida senza la nomina letta',
    input: { adminHost: true, session: passkeySession() },
    expected: 'not_found',
  },
  {
    label: 'amministratore con una sessione password',
    input: {
      adminHost: true,
      session: { ok: true, userId: 'admin-1', kind: 'password', passkeyId: null },
      nomination: { since: NOMINATED, passkeyCreatedAt: null },
    },
    expected: 'passkey_required',
  },
  {
    label: 'amministratore con una sessione password_totp (ADM-001: password e TOTP non bastano)',
    input: {
      adminHost: true,
      session: { ok: true, userId: 'admin-1', kind: 'password_totp', passkeyId: null },
      nomination: { since: NOMINATED, passkeyCreatedAt: null },
    },
    expected: 'passkey_required',
  },
  {
    label: 'amministratore con una sessione password_totp e un passkeyId rimasto, passkey dopo la nomina',
    input: {
      adminHost: true,
      session: { ok: true, userId: 'admin-1', kind: 'password_totp', passkeyId: 'pk-1' },
      nomination: AFTER,
    },
    expected: 'passkey_required',
  },
  {
    label: 'amministratore con una sessione passkey e passkeyId nullo',
    input: { adminHost: true, session: passkeySession(null), nomination: AFTER },
    expected: 'passkey_required',
  },
  {
    label: 'amministratore con una sessione passkey la cui passkey non c’è più (data nulla)',
    input: { adminHost: true, session: passkeySession(), nomination: { since: NOMINATED, passkeyCreatedAt: null } },
    expected: 'passkey_required',
  },
  {
    label: 'passkey creata prima della nomina (per esempio come titolare di un negozio)',
    input: {
      adminHost: true,
      session: passkeySession(),
      nomination: { since: NOMINATED, passkeyCreatedAt: ms(NOMINATED, -MINUTE) },
    },
    expected: 'passkey_required',
  },
  {
    label: 'passkey creata nello stesso istante della nomina',
    input: {
      adminHost: true,
      session: passkeySession(),
      nomination: { since: NOMINATED, passkeyCreatedAt: NOMINATED },
    },
    expected: 'passkey_required',
  },
  {
    label: 'passkey creata 1 millisecondo dopo la nomina',
    input: {
      adminHost: true,
      session: passkeySession(),
      nomination: { since: NOMINATED, passkeyCreatedAt: ms(NOMINATED, 1) },
    },
    expected: 'ok',
  },
  {
    label: 'passkey creata un minuto dopo la nomina',
    input: { adminHost: true, session: passkeySession(), nomination: AFTER },
    expected: 'ok',
  },
];

describe('decideAdminAccess', () => {
  it.each(CASES)('ADM-001 ADM-002 ADM-011: $label → $expected', ({ input, expected }) => {
    expect(decideAdminAccess(input)).toEqual(expected === 'ok' ? { ok: true } : { ok: false, denial: expected });
  });

  it('ADM-001: la funzione è pura: non cambia i dati ricevuti e con gli stessi dati dà la stessa decisione', () => {
    const input: AdminAccessInput = { adminHost: true, session: passkeySession(), nomination: AFTER };
    const copy = structuredClone(input);
    const first = decideAdminAccess(input);
    expect(decideAdminAccess(input)).toEqual(first);
    expect(input).toEqual(copy);
  });
});

describe('risposte dei rifiuti', () => {
  beforeAll(() => {
    vi.stubEnv('__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS', 'true');
  });
  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    ['not_found', 404, 'NOT_FOUND'],
    ['expired', 404, 'NOT_FOUND'],
    ['passkey_required', 403, 'PASSKEY_REQUIRED'],
  ] as const)(
    'ADM-001 ADM-002: nei route handler %s risponde %i con { code: %s, message } e un messaggio italiano',
    async (denial, status, code) => {
      const response = adminDenialResponse(denial);
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({ code, message: expect.stringMatching(/\S/) });
    },
  );

  /** L'esito di throwAdminDenial letto con gli aiuti di Next; ogni altro errore risale. */
  function thrown(denial: AdminDenial) {
    try {
      throwAdminDenial(denial);
    } catch (error) {
      if (isRedirectError(error)) {
        return { kind: 'redirect', url: getURLFromRedirectError(error), status: getRedirectStatusCodeFromError(error) };
      }
      if (isHTTPAccessFallbackError(error)) return { kind: 'http', status: getAccessFallbackHTTPStatus(error) };
      throw error;
    }
    throw new Error('throwAdminDenial non ha lanciato');
  }

  it('ADM-002: nelle pagine e nelle azioni not_found è notFound() (404)', () => {
    expect(thrown('not_found')).toEqual({ kind: 'http', status: 404 });
  });

  it('ACC-007: nelle pagine e nelle azioni expired rimanda al login del pannello, /accedi, con 307', () => {
    expect(thrown('expired')).toEqual({ kind: 'redirect', url: '/accedi', status: 307 });
  });

  it('ADM-001: nelle pagine e nelle azioni passkey_required è forbidden() (403)', () => {
    expect(thrown('passkey_required')).toEqual({ kind: 'http', status: 403 });
  });
});
