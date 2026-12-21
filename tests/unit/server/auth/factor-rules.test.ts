import { describe, expect, it } from 'vitest';
import {
  checkFactorChange,
  checkOwnerChange,
  checkRecoveryPhoneChange,
  type FactorRuleInput,
} from '@/server/auth/factor-rules';

// Regole di ACC-008 sull'aggiunta e sulla rimozione dei secondi fattori (03 ACC-008 e §Plugin `sessionPolicy`, hook
// prima di ogni endpoint; ACC-T03, nota (8) del piano: funzione pura in src/server/auth/factor-rules.ts, con `now`
// passato dal test). Codici dei rifiuti (tutti 403 nell'hook):
// - FACTOR_ENROLL_CONFIRMATION_REQUIRED: sessione `password` di un utente senza fattori che non viene da
//   invites/accept di meno di 5 minuti e non è confermata dal link (factorEnrollUntil nel futuro);
// - LAST_FACTOR: la rimozione lascerebbe l'utente senza fattori;
// - RECENT_STRONG_AUTH_REQUIRED: ogni altro caso (sessione non abbastanza forte o non recente; lo stesso codice di
//   POST /api/account/recovery-phone, 03 §Endpoint dell'account).
// Per gli amministratori della piattaforma vale la variante di ACC-008: solo sessioni `passkey` (più la sessione
// `enrollment` per la registrazione della passkey) e, da ADM-T01 (07, nota (6) del piano), per le aggiunte
// (`add-passkey`, `add-totp`) con una sessione `passkey` recente anche la data della passkey della sessione: l'input
// porta `platformAdminSince` (platform_admin_since dell'utente) e `passkeyCreatedAt` (createdAt della passkey indicata
// da passkeyId, letta per id e utente; null se passkeyId è nullo o la riga manca), e senza una data della passkey
// successiva alla nomina il rifiuto è PASSKEY_REQUIRED (anche il 403 dell'hook). Prima si controllano tipo e
// recentezza della sessione (RECENT_STRONG_AUTH_REQUIRED), poi le date. Le rimozioni, la rigenerazione dei codici e la
// sessione enrollment non guardano le date; per chi non è amministratore le date non contano.

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const NOW = new Date('2026-11-30T12:00:00.000Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const ahead = (ms: number) => new Date(NOW.getTime() + ms);

type Change = FactorRuleInput['change'];
type Session = FactorRuleInput['session'];
type Factors = FactorRuleInput['factors'];

const NO_FACTORS: Factors = { passkeys: 0, totpEnabled: false };
const ONE_PASSKEY: Factors = { passkeys: 1, totpEnabled: false };
const TWO_PASSKEYS: Factors = { passkeys: 2, totpEnabled: false };
const TOTP_ONLY: Factors = { passkeys: 0, totpEnabled: true };
const PASSKEY_AND_TOTP: Factors = { passkeys: 1, totpEnabled: true };

function session(kind: string, authenticatedAgoMs: number, extra: Partial<Session> = {}): Session {
  return { kind, authenticatedAt: ago(authenticatedAgoMs), fromInvite: null, factorEnrollUntil: null, ...extra };
}

interface RuleCase {
  label: string;
  change: Change;
  session: Session;
  factors: Factors;
  admin?: boolean;
  /** platform_admin_since e createdAt della passkey della sessione (ADM-T01); senza, i due campi non si passano. */
  dates?: { since: Date | null; passkeyCreatedAt: Date | null };
  expected:
    'ok' | 'RECENT_STRONG_AUTH_REQUIRED' | 'FACTOR_ENROLL_CONFIRMATION_REQUIRED' | 'LAST_FACTOR' | 'PASSKEY_REQUIRED';
}

/** La nomina di un'ora fa e una passkey creata dopo (ADM-T01). */
const NOMINATED = ago(HOUR);
const PASSKEY_AFTER = { since: NOMINATED, passkeyCreatedAt: ago(30 * MINUTE) };
const PASSKEY_BEFORE = { since: NOMINATED, passkeyCreatedAt: ago(2 * HOUR) };

const FRESH = 4 * MINUTE + 59 * SECOND;
const STALE = 5 * MINUTE + SECOND;

const CASES: RuleCase[] = [
  // --- Primo fattore (utente senza fattori, sessione password) ---
  {
    label: 'passkey, nessun fattore, sessione password da invites/accept di 4 minuti e 59 secondi',
    change: 'add-passkey',
    session: session('password', FRESH, { fromInvite: true }),
    factors: NO_FACTORS,
    expected: 'ok',
  },
  {
    label: 'TOTP, nessun fattore, sessione password da invites/accept di 4 minuti e 59 secondi',
    change: 'add-totp',
    session: session('password', FRESH, { fromInvite: true }),
    factors: NO_FACTORS,
    expected: 'ok',
  },
  {
    label: 'passkey, nessun fattore, sessione password da invites/accept di 5 minuti e 1 secondo',
    change: 'add-passkey',
    session: session('password', STALE, { fromInvite: true }),
    factors: NO_FACTORS,
    expected: 'FACTOR_ENROLL_CONFIRMATION_REQUIRED',
  },
  {
    label: 'passkey, nessun fattore, sessione password da invites/accept di esattamente 5 minuti',
    change: 'add-passkey',
    session: session('password', 5 * MINUTE, { fromInvite: true }),
    factors: NO_FACTORS,
    expected: 'FACTOR_ENROLL_CONFIRMATION_REQUIRED',
  },
  {
    label: 'passkey, nessun fattore, sessione password di login di 10 secondi (né invito né link)',
    change: 'add-passkey',
    session: session('password', 10 * SECOND),
    factors: NO_FACTORS,
    expected: 'FACTOR_ENROLL_CONFIRMATION_REQUIRED',
  },
  {
    label: 'TOTP, nessun fattore, sessione password di login di 10 secondi (né invito né link)',
    change: 'add-totp',
    session: session('password', 10 * SECOND),
    factors: NO_FACTORS,
    expected: 'FACTOR_ENROLL_CONFIRMATION_REQUIRED',
  },
  {
    label: 'passkey, nessun fattore, sessione password di 2 ore confermata dal link (factorEnrollUntil fra 1 minuto)',
    change: 'add-passkey',
    session: session('password', 2 * HOUR, { factorEnrollUntil: ahead(MINUTE) }),
    factors: NO_FACTORS,
    expected: 'ok',
  },
  {
    label: 'TOTP, nessun fattore, sessione password confermata dal link (factorEnrollUntil fra 1 minuto)',
    change: 'add-totp',
    session: session('password', 2 * HOUR, { factorEnrollUntil: ahead(MINUTE) }),
    factors: NO_FACTORS,
    expected: 'ok',
  },
  {
    label: 'passkey, nessun fattore, conferma del link scaduta da 1 secondo',
    change: 'add-passkey',
    session: session('password', 2 * HOUR, { factorEnrollUntil: ago(SECOND) }),
    factors: NO_FACTORS,
    expected: 'FACTOR_ENROLL_CONFIRMATION_REQUIRED',
  },
  {
    label: 'passkey, nessun fattore, conferma del link che scade adesso (factorEnrollUntil = now)',
    change: 'add-passkey',
    session: session('password', 2 * HOUR, { factorEnrollUntil: NOW }),
    factors: NO_FACTORS,
    expected: 'FACTOR_ENROLL_CONFIRMATION_REQUIRED',
  },
  {
    label: 'passkey, nessun fattore, fromInvite falso e recente',
    change: 'add-passkey',
    session: session('password', 10 * SECOND, { fromInvite: false }),
    factors: NO_FACTORS,
    expected: 'FACTOR_ENROLL_CONFIRMATION_REQUIRED',
  },
  // --- Con almeno un fattore una sessione password non aggiunge mai ---
  {
    label: 'passkey, utente con una passkey, sessione password da invites/accept recente',
    change: 'add-passkey',
    session: session('password', 10 * SECOND, { fromInvite: true }),
    factors: ONE_PASSKEY,
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  {
    label: 'TOTP, utente con una passkey, sessione password confermata dal link',
    change: 'add-totp',
    session: session('password', 10 * SECOND, { factorEnrollUntil: ahead(5 * MINUTE) }),
    factors: ONE_PASSKEY,
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  {
    label: 'passkey, utente con il solo TOTP, sessione password di 10 secondi',
    change: 'add-passkey',
    session: session('password', 10 * SECOND),
    factors: TOTP_ONLY,
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  // --- Sessioni forti ---
  {
    label: 'passkey, utente con una passkey, sessione passkey di 4 minuti e 59 secondi',
    change: 'add-passkey',
    session: session('passkey', FRESH),
    factors: ONE_PASSKEY,
    expected: 'ok',
  },
  {
    label: 'TOTP, utente con una passkey, sessione passkey di 4 minuti e 59 secondi',
    change: 'add-totp',
    session: session('passkey', FRESH),
    factors: ONE_PASSKEY,
    expected: 'ok',
  },
  {
    label: 'passkey, utente con il TOTP, sessione password_totp di 4 minuti',
    change: 'add-passkey',
    session: session('password_totp', 4 * MINUTE),
    factors: TOTP_ONLY,
    expected: 'ok',
  },
  {
    label: 'passkey, utente con una passkey, sessione passkey di 5 minuti e 1 secondo',
    change: 'add-passkey',
    session: session('passkey', STALE),
    factors: ONE_PASSKEY,
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  {
    label: 'TOTP, utente con una passkey, sessione passkey di 5 minuti e 1 secondo',
    change: 'add-totp',
    session: session('passkey', STALE),
    factors: ONE_PASSKEY,
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  {
    label: 'passkey, kind sconosciuto e recente',
    change: 'add-passkey',
    session: session('magic', 10 * SECOND),
    factors: ONE_PASSKEY,
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  // --- Sessione enrollment: solo la registrazione della passkey, entro la sua durata ---
  {
    label: 'passkey, sessione enrollment di 20 minuti (il limite dei 5 minuti non vale)',
    change: 'add-passkey',
    session: session('enrollment', 20 * MINUTE),
    factors: NO_FACTORS,
    admin: true,
    expected: 'ok',
  },
  {
    label: 'TOTP, sessione enrollment recente',
    change: 'add-totp',
    session: session('enrollment', 10 * SECOND),
    factors: NO_FACTORS,
    admin: true,
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  {
    label: 'rimozione di una passkey, sessione enrollment recente, due passkey',
    change: 'remove-passkey',
    session: session('enrollment', 10 * SECOND),
    factors: TWO_PASSKEYS,
    admin: true,
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  {
    label: 'codici di recupero, sessione enrollment recente',
    change: 'regenerate-backup-codes',
    session: session('enrollment', 10 * SECOND),
    factors: PASSKEY_AND_TOTP,
    admin: true,
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  // --- Amministratori: solo passkey ---
  {
    label: 'amministratore, passkey, sessione password_totp recente',
    change: 'add-passkey',
    session: session('password_totp', 10 * SECOND),
    factors: PASSKEY_AND_TOTP,
    admin: true,
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  {
    label: 'amministratore, TOTP, sessione password_totp recente',
    change: 'add-totp',
    session: session('password_totp', 10 * SECOND),
    factors: TOTP_ONLY,
    admin: true,
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  {
    label: 'amministratore, TOTP, sessione passkey recente, passkey creata dopo la nomina',
    change: 'add-totp',
    session: session('passkey', 10 * SECOND),
    factors: ONE_PASSKEY,
    admin: true,
    dates: PASSKEY_AFTER,
    expected: 'ok',
  },
  // --- Amministratori, ADM-T01: la passkey della sessione creata dopo la nomina, per le aggiunte ---
  {
    label: 'amministratore, passkey, sessione passkey recente, passkey creata dopo la nomina',
    change: 'add-passkey',
    session: session('passkey', 10 * SECOND),
    factors: ONE_PASSKEY,
    admin: true,
    dates: PASSKEY_AFTER,
    expected: 'ok',
  },
  {
    label: 'amministratore, passkey, sessione passkey recente, passkey creata 1 millisecondo dopo la nomina',
    change: 'add-passkey',
    session: session('passkey', 10 * SECOND),
    factors: ONE_PASSKEY,
    admin: true,
    dates: { since: NOMINATED, passkeyCreatedAt: new Date(NOMINATED.getTime() + 1) },
    expected: 'ok',
  },
  {
    label: 'amministratore, passkey, sessione passkey recente, passkey creata prima della nomina',
    change: 'add-passkey',
    session: session('passkey', 10 * SECOND),
    factors: ONE_PASSKEY,
    admin: true,
    dates: PASSKEY_BEFORE,
    expected: 'PASSKEY_REQUIRED',
  },
  {
    label: 'amministratore, TOTP, sessione passkey recente, passkey creata prima della nomina',
    change: 'add-totp',
    session: session('passkey', 10 * SECOND),
    factors: ONE_PASSKEY,
    admin: true,
    dates: PASSKEY_BEFORE,
    expected: 'PASSKEY_REQUIRED',
  },
  {
    label: 'amministratore, passkey, sessione passkey recente, passkey creata nell’istante della nomina',
    change: 'add-passkey',
    session: session('passkey', 10 * SECOND),
    factors: ONE_PASSKEY,
    admin: true,
    dates: { since: NOMINATED, passkeyCreatedAt: NOMINATED },
    expected: 'PASSKEY_REQUIRED',
  },
  {
    label: 'amministratore, TOTP, sessione passkey recente, passkey della sessione mancante (passkeyId nullo)',
    change: 'add-totp',
    session: session('passkey', 10 * SECOND),
    factors: ONE_PASSKEY,
    admin: true,
    dates: { since: NOMINATED, passkeyCreatedAt: null },
    expected: 'PASSKEY_REQUIRED',
  },
  {
    label: 'amministratore, passkey, sessione passkey recente, data di nomina nulla',
    change: 'add-passkey',
    session: session('passkey', 10 * SECOND),
    factors: ONE_PASSKEY,
    admin: true,
    dates: { since: null, passkeyCreatedAt: ago(30 * MINUTE) },
    expected: 'PASSKEY_REQUIRED',
  },
  {
    label: 'amministratore, passkey, sessione passkey recente, senza le date',
    change: 'add-passkey',
    session: session('passkey', 10 * SECOND),
    factors: ONE_PASSKEY,
    admin: true,
    expected: 'PASSKEY_REQUIRED',
  },
  {
    label: 'amministratore, passkey, sessione passkey di 5 minuti e 1 secondo, passkey dopo la nomina',
    change: 'add-passkey',
    session: session('passkey', STALE),
    factors: ONE_PASSKEY,
    admin: true,
    dates: PASSKEY_AFTER,
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  {
    label: 'amministratore, passkey, sessione passkey di 5 minuti e 1 secondo, passkey prima della nomina',
    change: 'add-passkey',
    session: session('passkey', STALE),
    factors: ONE_PASSKEY,
    admin: true,
    dates: PASSKEY_BEFORE,
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  {
    label: 'amministratore, passkey, sessione password_totp recente, passkey dopo la nomina',
    change: 'add-passkey',
    session: session('password_totp', 10 * SECOND),
    factors: PASSKEY_AND_TOTP,
    admin: true,
    dates: PASSKEY_AFTER,
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  {
    label: 'amministratore, passkey, sessione enrollment di 6 minuti, senza le date',
    change: 'add-passkey',
    session: session('enrollment', 6 * MINUTE),
    factors: NO_FACTORS,
    admin: true,
    expected: 'ok',
  },
  {
    label:
      'amministratore, rimozione di una passkey, sessione passkey recente, passkey prima della nomina, due passkey',
    change: 'remove-passkey',
    session: session('passkey', 10 * SECOND),
    factors: TWO_PASSKEYS,
    admin: true,
    dates: PASSKEY_BEFORE,
    expected: 'ok',
  },
  {
    label: 'amministratore, codici di recupero, sessione passkey recente, passkey prima della nomina',
    change: 'regenerate-backup-codes',
    session: session('passkey', 10 * SECOND),
    factors: PASSKEY_AND_TOTP,
    admin: true,
    dates: PASSKEY_BEFORE,
    expected: 'ok',
  },
  {
    label: 'non amministratore, passkey, sessione passkey recente, date di una passkey precedente (non contano)',
    change: 'add-passkey',
    session: session('passkey', 10 * SECOND),
    factors: ONE_PASSKEY,
    dates: PASSKEY_BEFORE,
    expected: 'ok',
  },
  {
    label: 'amministratore, rimozione di una passkey, sessione password_totp recente, due passkey',
    change: 'remove-passkey',
    session: session('password_totp', 10 * SECOND),
    factors: { passkeys: 2, totpEnabled: true },
    admin: true,
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  {
    label: 'amministratore, codici di recupero, sessione password_totp recente',
    change: 'regenerate-backup-codes',
    session: session('password_totp', 10 * SECOND),
    factors: PASSKEY_AND_TOTP,
    admin: true,
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  {
    label: 'amministratore, codici di recupero, sessione passkey recente',
    change: 'regenerate-backup-codes',
    session: session('passkey', 10 * SECOND),
    factors: PASSKEY_AND_TOTP,
    admin: true,
    expected: 'ok',
  },
  // --- Rimozione di una passkey ---
  {
    label: 'rimozione di una passkey, sessione passkey recente, due passkey',
    change: 'remove-passkey',
    session: session('passkey', FRESH),
    factors: TWO_PASSKEYS,
    expected: 'ok',
  },
  {
    label: 'rimozione di una passkey, sessione passkey recente, una passkey e niente TOTP',
    change: 'remove-passkey',
    session: session('passkey', FRESH),
    factors: ONE_PASSKEY,
    expected: 'LAST_FACTOR',
  },
  {
    label: 'rimozione di una passkey, sessione password_totp recente, una passkey e il TOTP',
    change: 'remove-passkey',
    session: session('password_totp', FRESH),
    factors: PASSKEY_AND_TOTP,
    expected: 'ok',
  },
  {
    label: 'rimozione di una passkey, sessione password recente, una passkey',
    change: 'remove-passkey',
    session: session('password', 10 * SECOND),
    factors: ONE_PASSKEY,
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  {
    label: 'rimozione di una passkey, sessione password da invites/accept recente, due passkey',
    change: 'remove-passkey',
    session: session('password', 10 * SECOND, { fromInvite: true, factorEnrollUntil: ahead(MINUTE) }),
    factors: TWO_PASSKEYS,
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  {
    label: 'rimozione di una passkey, sessione passkey di 5 minuti e 1 secondo, due passkey',
    change: 'remove-passkey',
    session: session('passkey', STALE),
    factors: TWO_PASSKEYS,
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  // --- Disattivazione del TOTP ---
  {
    label: 'disattivazione del TOTP, sessione passkey recente, una passkey e il TOTP',
    change: 'remove-totp',
    session: session('passkey', FRESH),
    factors: PASSKEY_AND_TOTP,
    expected: 'ok',
  },
  {
    label: 'disattivazione del TOTP, sessione password_totp recente, il solo TOTP',
    change: 'remove-totp',
    session: session('password_totp', FRESH),
    factors: TOTP_ONLY,
    expected: 'LAST_FACTOR',
  },
  {
    label: 'disattivazione del TOTP, sessione password recente, passkey e TOTP',
    change: 'remove-totp',
    session: session('password', 10 * SECOND),
    factors: PASSKEY_AND_TOTP,
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  {
    label: 'disattivazione del TOTP, sessione passkey di 5 minuti e 1 secondo, passkey e TOTP',
    change: 'remove-totp',
    session: session('passkey', STALE),
    factors: PASSKEY_AND_TOTP,
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  // --- Rigenerazione dei codici di recupero: la regola della rimozione senza LAST_FACTOR ---
  {
    label: 'codici di recupero, sessione password_totp recente, il solo TOTP',
    change: 'regenerate-backup-codes',
    session: session('password_totp', FRESH),
    factors: TOTP_ONLY,
    expected: 'ok',
  },
  {
    label: 'codici di recupero, sessione password_totp di 5 minuti e 1 secondo',
    change: 'regenerate-backup-codes',
    session: session('password_totp', STALE),
    factors: TOTP_ONLY,
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  {
    label: 'codici di recupero, sessione password recente',
    change: 'regenerate-backup-codes',
    session: session('password', 10 * SECOND),
    factors: TOTP_ONLY,
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
];

describe('checkFactorChange', () => {
  it.each(CASES)('ACC-008: $label → $expected', ({ change, session: value, factors, admin, dates, expected }) => {
    const input: FactorRuleInput = { change, session: value, factors, isPlatformAdmin: admin ?? false, now: NOW };
    if (dates !== undefined) {
      input.platformAdminSince = dates.since;
      input.passkeyCreatedAt = dates.passkeyCreatedAt;
    }
    const decision = checkFactorChange(input);
    expect(decision).toEqual(expected === 'ok' ? { allowed: true } : { allowed: false, code: expected });
  });

  it('ACC-008: la funzione è pura: non cambia la sessione né i fattori ricevuti', () => {
    const value = session('password', 10 * SECOND, { fromInvite: true });
    const factors = { ...NO_FACTORS };
    const copy = structuredClone({ value, factors });
    checkFactorChange({ change: 'add-passkey', session: value, factors, isPlatformAdmin: false, now: NOW });
    expect({ value, factors }).toEqual(copy);
  });
});

// ACC-T04b (03 ACC-006, r. 34 e r. 122; nota (5) del piano): chi può cambiare il numero di telefono di recupero. Il
// numero decide la verifica d'identità prima di un admin:reset-2fa, che toglie tutti i fattori (ACC-014), quindi non è
// più facile da cambiare di un fattore: serve una sessione passkey o password_totp con un accesso di meno di 5 minuti
// (isRecentAuth: esattamente 5 minuti non sono più recenti), e per gli amministratori della piattaforma solo passkey,
// come per la rimozione dei loro fattori (r. 48). Una sessione password non lo cambia mai, nemmeno se viene da
// invites/accept o è confermata dal link del primo fattore (quelle autorizzano solo l'aggiunta del primo fattore); la
// sessione enrollment e un kind sconosciuto nemmeno. Il confronto con la data di nomina che ADM-T01 aggiunge alle
// aggiunte di fattori qui non si applica. checkRecoveryPhoneChange è una funzione pura, con `now` passato dal test
// (lontano dall'ora vera: un calcolo con l'ora vera non passa); il rifiuto è RECENT_STRONG_AUTH_REQUIRED, il 403 di
// POST /api/account/recovery-phone.

interface PhoneCase {
  label: string;
  session: Session;
  admin?: boolean;
  expected: 'ok' | 'RECENT_STRONG_AUTH_REQUIRED';
}

const PHONE_CASES: PhoneCase[] = [
  // --- Sessioni forti e recenti ---
  { label: 'sessione passkey di 10 secondi', session: session('passkey', 10 * SECOND), expected: 'ok' },
  { label: 'sessione passkey di 4 minuti e 59 secondi', session: session('passkey', FRESH), expected: 'ok' },
  { label: 'sessione password_totp di 10 secondi', session: session('password_totp', 10 * SECOND), expected: 'ok' },
  {
    label: 'sessione password_totp di 4 minuti e 59 secondi',
    session: session('password_totp', FRESH),
    expected: 'ok',
  },
  // --- Sessioni forti ma non più recenti ---
  {
    label: 'sessione passkey di esattamente 5 minuti',
    session: session('passkey', 5 * MINUTE),
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  {
    label: 'sessione passkey di 5 minuti e 1 secondo',
    session: session('passkey', STALE),
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  {
    label: 'sessione password_totp di 5 minuti e 1 secondo',
    session: session('password_totp', STALE),
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  {
    label: 'sessione password_totp di 2 ore',
    session: session('password_totp', 2 * HOUR),
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  // --- Sessioni che non cambiano mai il numero ---
  {
    label: 'sessione password di 10 secondi',
    session: session('password', 10 * SECOND),
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  {
    label: 'sessione password da invites/accept di 10 secondi',
    session: session('password', 10 * SECOND, { fromInvite: true }),
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  {
    label: 'sessione password confermata dal link del primo fattore (factorEnrollUntil fra 5 minuti)',
    session: session('password', 10 * SECOND, { factorEnrollUntil: ahead(5 * MINUTE) }),
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  {
    label: 'sessione enrollment di 10 secondi',
    session: session('enrollment', 10 * SECOND),
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  {
    label: 'kind sconosciuto e recente',
    session: session('magic', 10 * SECOND),
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  // --- Amministratori della piattaforma: solo passkey ---
  {
    label: 'amministratore, sessione passkey di 10 secondi',
    session: session('passkey', 10 * SECOND),
    admin: true,
    expected: 'ok',
  },
  {
    label: 'amministratore, sessione passkey di 4 minuti e 59 secondi',
    session: session('passkey', FRESH),
    admin: true,
    expected: 'ok',
  },
  {
    label: 'amministratore, sessione passkey di 5 minuti e 1 secondo',
    session: session('passkey', STALE),
    admin: true,
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  {
    label: 'amministratore, sessione password_totp di 10 secondi',
    session: session('password_totp', 10 * SECOND),
    admin: true,
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  {
    label: 'amministratore, sessione password di 10 secondi',
    session: session('password', 10 * SECOND),
    admin: true,
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  {
    label: 'amministratore, sessione enrollment di 10 secondi',
    session: session('enrollment', 10 * SECOND),
    admin: true,
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
];

describe('checkRecoveryPhoneChange', () => {
  it.each(PHONE_CASES)('ACC-006: numero di recupero, $label → $expected', ({ session: value, admin, expected }) => {
    const decision = checkRecoveryPhoneChange({ session: value, isPlatformAdmin: admin ?? false, now: NOW });
    expect(decision).toEqual(expected === 'ok' ? { allowed: true } : { allowed: false, code: expected });
  });

  it('ACC-006: la funzione è pura: non cambia la sessione ricevuta e con lo stesso now dà la stessa decisione', () => {
    const value = session('passkey', FRESH);
    const copy = structuredClone(value);
    const first = checkRecoveryPhoneChange({ session: value, isPlatformAdmin: false, now: NOW });
    expect(checkRecoveryPhoneChange({ session: value, isPlatformAdmin: false, now: NOW })).toEqual(first);
    expect(value).toEqual(copy);
  });
});

// ACC-T05 (03 ACC-011, r. 122 e §Compiti; note (5) e (8)(c)(v) del piano): chi può toccare il ruolo di titolare di un
// negozio (promozione a titolare, declassamento o disattivazione di un titolare, anche di sé stessi; la stessa regola
// varrà per gli inviti con ruolo owner di ACC-T06). La regola è la stessa di checkRecoveryPhoneChange: una sessione
// passkey, oppure password_totp per chi non è amministratore della piattaforma, con un accesso di meno di
// platform.factors.recentAuthMinutes (5) minuti; esattamente 5 minuti non sono più recenti. Una sessione password,
// enrollment o di tipo sconosciuto, una sessione forte non recente e la password_totp di un amministratore danno
// RECENT_STRONG_AUTH_REQUIRED, che updateMemberRole e deactivateMembership restituiscono senza scritture.
// checkOwnerChange è una funzione pura nuova di src/server/auth/factor-rules.ts, con `now` passato dal test: in fase
// test non esiste, quindi i test qui sotto falliscono con «checkOwnerChange is not a function», e quelli sopra no.

/** La sessione che tocca un titolare: contano solo il metodo e l'ora dell'accesso. */
function ownerSession(kind: string, authenticatedAgoMs: number): { kind: string; authenticatedAt: Date } {
  return { kind, authenticatedAt: ago(authenticatedAgoMs) };
}

interface OwnerCase {
  label: string;
  session: { kind: string; authenticatedAt: Date };
  admin?: boolean;
  expected: 'ok' | 'RECENT_STRONG_AUTH_REQUIRED';
}

const OWNER_CASES: OwnerCase[] = [
  // --- Sessioni forti e recenti ---
  { label: 'sessione passkey di 10 secondi', session: ownerSession('passkey', 10 * SECOND), expected: 'ok' },
  { label: 'sessione passkey di 4 minuti e 59 secondi', session: ownerSession('passkey', FRESH), expected: 'ok' },
  {
    label: 'sessione passkey di 5 minuti meno 1 millisecondo',
    session: ownerSession('passkey', 5 * MINUTE - 1),
    expected: 'ok',
  },
  {
    label: 'sessione password_totp di 10 secondi',
    session: ownerSession('password_totp', 10 * SECOND),
    expected: 'ok',
  },
  {
    label: 'sessione password_totp di 4 minuti e 59 secondi',
    session: ownerSession('password_totp', FRESH),
    expected: 'ok',
  },
  // --- Il limite dei 5 minuti ---
  {
    label: 'sessione passkey di esattamente 5 minuti',
    session: ownerSession('passkey', 5 * MINUTE),
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  {
    label: 'sessione password_totp di esattamente 5 minuti',
    session: ownerSession('password_totp', 5 * MINUTE),
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  {
    label: 'sessione passkey di 5 minuti e 1 secondo',
    session: ownerSession('passkey', STALE),
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  {
    label: 'sessione passkey di 6 minuti',
    session: ownerSession('passkey', 6 * MINUTE),
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  {
    label: 'sessione password_totp di 2 ore',
    session: ownerSession('password_totp', 2 * HOUR),
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  // --- Sessioni che non toccano mai un titolare ---
  {
    label: 'sessione password di 10 secondi',
    session: ownerSession('password', 10 * SECOND),
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  {
    label: 'sessione enrollment di 10 secondi',
    session: ownerSession('enrollment', 10 * SECOND),
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  {
    label: 'kind sconosciuto e recente',
    session: ownerSession('magic', 10 * SECOND),
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  // --- Amministratori della piattaforma: solo passkey ---
  {
    label: 'amministratore, sessione passkey di 10 secondi',
    session: ownerSession('passkey', 10 * SECOND),
    admin: true,
    expected: 'ok',
  },
  {
    label: 'amministratore, sessione password_totp di 10 secondi',
    session: ownerSession('password_totp', 10 * SECOND),
    admin: true,
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  {
    label: 'amministratore, sessione passkey di 5 minuti e 1 secondo',
    session: ownerSession('passkey', STALE),
    admin: true,
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
  {
    label: 'amministratore, sessione password di 10 secondi',
    session: ownerSession('password', 10 * SECOND),
    admin: true,
    expected: 'RECENT_STRONG_AUTH_REQUIRED',
  },
];

describe('checkOwnerChange', () => {
  it.each(OWNER_CASES)(
    'ACC-011: modifica di un titolare, $label → $expected',
    ({ session: value, admin, expected }) => {
      const decision = checkOwnerChange({ session: value, isPlatformAdmin: admin ?? false, now: NOW });
      expect(decision).toEqual(expected === 'ok' ? { allowed: true } : { allowed: false, code: expected });
    },
  );

  it('ACC-011: la regola è la stessa di checkRecoveryPhoneChange, per ogni caso del numero di recupero', () => {
    for (const { label, session: value, admin } of PHONE_CASES) {
      const input = { session: { kind: value.kind, authenticatedAt: value.authenticatedAt }, now: NOW };
      expect(checkOwnerChange({ ...input, isPlatformAdmin: admin ?? false }), label).toEqual(
        checkRecoveryPhoneChange({ ...input, isPlatformAdmin: admin ?? false }),
      );
    }
  });

  it('ACC-011: la funzione è pura: non cambia la sessione ricevuta e con lo stesso now dà la stessa decisione', () => {
    const value = ownerSession('password_totp', FRESH);
    const copy = structuredClone(value);
    const first = checkOwnerChange({ session: value, isPlatformAdmin: false, now: NOW });
    expect(checkOwnerChange({ session: value, isPlatformAdmin: false, now: NOW })).toEqual(first);
    expect(first).toEqual({ allowed: true });
    expect(value).toEqual(copy);
  });
});
