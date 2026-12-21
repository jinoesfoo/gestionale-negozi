import { describe, expect, it } from 'vitest';
import { memberActionMeta, parseMemberInput } from '@/server/auth/members';

// Le funzioni pure delle azioni server della pagina dei membri /n/<slug>/membri (03 ACC-010 e ACC-011; OPS-020; ACC-T05,
// note (8)(b) e (10)(a) del piano), in src/server/auth/members.ts:
// - parseMemberInput(formData): l'input del client di changeMemberRole e deactivateMember. React decodifica gli
//   argomenti di un'azione da ciò che manda il client, quindi l'argomento deve essere davvero un FormData (non una
//   stringa, null o un oggetto con un metodo get); i campi sono 'membershipId', un UUID in minuscolo, e 'role', facoltativo
//   (assente → null), che se c'è deve essere una stringa fra owner, manager e accountant (operator, un ruolo sconosciuto
//   o un File no). Ogni altro input → { ok: false, code: 'INVALID_INPUT', message } con il messaggio italiano esatto.
// - memberActionMeta(headers): IP, user-agent e i due sec-fetch-* della riga di registro (member_role_changed,
//   member_deactivated, access_denied): ip è il primo indirizzo di X-Forwarded-For se è un IPv4 o IPv6 valido
//   (altrimenti null, come validIp), sec-fetch-site solo fra cross-site, same-site, same-origin e none, sec-fetch-mode
//   solo fra navigate, no-cors, cors, same-origin e websocket (altrimenti null), come in recordAccessDenied.
// In fase test il modulo src/server/auth/members.ts non esiste: il file fallisce al caricamento.

const MEMBERSHIP_ID = '0193a1b2-0000-7000-8000-00000000c0de';
const OTHER_MEMBERSHIP_ID = 'f47ac10b-58cc-4372-a567-0e02b2c3d479';

const INVALID_INPUT = {
  ok: false,
  code: 'INVALID_INPUT',
  message: 'Dati non validi: ricarica la pagina e riprova.',
} as const;

function form(fields: Readonly<Record<string, string | File>>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.append(name, value);
  return data;
}

describe('parseMemberInput', () => {
  it.each(['owner', 'manager', 'accountant'] as const)(
    'ACC-010: un FormData con membershipId e role %s è valido',
    (role) => {
      expect(parseMemberInput(form({ membershipId: MEMBERSHIP_ID, role }))).toEqual({
        ok: true,
        membershipId: MEMBERSHIP_ID,
        role,
      });
    },
  );

  it('ACC-010: un FormData con il solo membershipId (la disattivazione) è valido, con role null', () => {
    expect(parseMemberInput(form({ membershipId: OTHER_MEMBERSHIP_ID }))).toEqual({
      ok: true,
      membershipId: OTHER_MEMBERSHIP_ID,
      role: null,
    });
  });

  it('ACC-010: i campi estranei, come lo stato rimandato dal browser, si ignorano', () => {
    const data = form({ membershipId: MEMBERSHIP_ID, role: 'manager', $ACTION_ID_prova: 'x', stato: '{"ok":true}' });
    expect(parseMemberInput(data)).toEqual({ ok: true, membershipId: MEMBERSHIP_ID, role: 'manager' });
  });

  it.each<[string, unknown]>([
    ['una stringa', `membershipId=${MEMBERSHIP_ID}&role=manager`],
    ['null', null],
    ['undefined', undefined],
    ['un numero', 42],
    [
      'un oggetto semplice con un metodo get',
      {
        get: (name: string) => (name === 'membershipId' ? MEMBERSHIP_ID : name === 'role' ? 'manager' : null),
        has: (name: string) => name === 'membershipId' || name === 'role',
      },
    ],
    ['un oggetto semplice con i campi', { membershipId: MEMBERSHIP_ID, role: 'manager' }],
    ['un URLSearchParams con i campi', new URLSearchParams({ membershipId: MEMBERSHIP_ID, role: 'manager' })],
    [
      'una Map con i campi',
      new Map([
        ['membershipId', MEMBERSHIP_ID],
        ['role', 'manager'],
      ]),
    ],
  ])('ACC-010: un argomento che non è un FormData (%s) → INVALID_INPUT', (_label, value) => {
    expect(parseMemberInput(value)).toEqual(INVALID_INPUT);
  });

  it.each<[string, Readonly<Record<string, string | File>>]>([
    ['membershipId mancante', { role: 'manager' }],
    ['membershipId vuoto', { membershipId: '', role: 'manager' }],
    ['membershipId che non è un UUID', { membershipId: 'membro-1', role: 'manager' }],
    ['membershipId numerico', { membershipId: '42', role: 'manager' }],
    ['membershipId con le maiuscole', { membershipId: MEMBERSHIP_ID.toUpperCase(), role: 'manager' }],
    ['membershipId senza trattini', { membershipId: MEMBERSHIP_ID.replaceAll('-', ''), role: 'manager' }],
    ['membershipId fra parentesi graffe', { membershipId: `{${MEMBERSHIP_ID}}`, role: 'manager' }],
    ['membershipId con spazi attorno', { membershipId: ` ${MEMBERSHIP_ID} `, role: 'manager' }],
    ['membershipId con un carattere in più', { membershipId: `${MEMBERSHIP_ID}0`, role: 'manager' }],
    [
      'membershipId come File',
      { membershipId: new File([MEMBERSHIP_ID], 'id.txt', { type: 'text/plain' }), role: 'manager' },
    ],
    ['membershipId mancante, senza role', {}],
  ])('ACC-010: %s → INVALID_INPUT', (_label, fields) => {
    expect(parseMemberInput(form(fields))).toEqual(INVALID_INPUT);
  });

  it.each<[string, string | File]>([
    ['operator (rifiutato in fase 0)', 'operator'],
    ['un ruolo sconosciuto', 'admin'],
    ['Owner con la maiuscola', 'Owner'],
    ['owner con uno spazio dopo', 'owner '],
    ['la stringa vuota', ''],
    ['un File', new File(['owner'], 'ruolo.txt', { type: 'text/plain' })],
  ])('ACC-010: role %s → INVALID_INPUT', (_label, role) => {
    expect(parseMemberInput(form({ membershipId: MEMBERSHIP_ID, role }))).toEqual(INVALID_INPUT);
  });
});

describe('memberActionMeta', () => {
  it('OPS-020: IP dal primo indirizzo di X-Forwarded-For, user-agent e i due sec-fetch-* noti', () => {
    const headers = new Headers({
      'x-forwarded-for': '203.0.113.7, 10.0.0.1',
      'user-agent': 'Mozilla/5.0 (prova)',
      'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'cors',
    });
    expect(memberActionMeta(headers)).toEqual({
      ip: '203.0.113.7',
      userAgent: 'Mozilla/5.0 (prova)',
      secFetchSite: 'same-origin',
      secFetchMode: 'cors',
    });
  });

  it('OPS-020: senza header tutti i valori sono null', () => {
    expect(memberActionMeta(new Headers())).toEqual({
      ip: null,
      userAgent: null,
      secFetchSite: null,
      secFetchMode: null,
    });
  });

  it.each<[string, string, string | null]>([
    ['un IPv4 solo', '198.51.100.23', '198.51.100.23'],
    ['un IPv4 con spazi attorno, primo di due', ' 198.51.100.23 , 203.0.113.9', '198.51.100.23'],
    ['un IPv6', '2001:db8::1', '2001:db8::1'],
    ['un IPv6 primo di due', '2001:db8::1, 203.0.113.9', '2001:db8::1'],
    ['un valore che non è un indirizzo', 'non-un-indirizzo', null],
    ['un indirizzo con una parte fuori intervallo', '203.0.113.300', null],
    ['un header vuoto', '', null],
  ])('OPS-020: X-Forwarded-For con %s → ip %j', (_label, forwarded, ip) => {
    expect(memberActionMeta(new Headers({ 'x-forwarded-for': forwarded })).ip).toBe(ip);
  });

  it.each(['cross-site', 'same-site', 'same-origin', 'none'])('OPS-020: sec-fetch-site %s si conserva', (value) => {
    expect(memberActionMeta(new Headers({ 'sec-fetch-site': value })).secFetchSite).toBe(value);
  });

  it.each(['evil', 'cross-site, same-origin', 'Same-Origin-Plus', 'site', ''])(
    'OPS-020: sec-fetch-site %j fuori dall’elenco noto → null',
    (value) => {
      expect(memberActionMeta(new Headers({ 'sec-fetch-site': value })).secFetchSite).toBeNull();
    },
  );

  it.each(['navigate', 'no-cors', 'cors', 'same-origin', 'websocket'])(
    'OPS-020: sec-fetch-mode %s si conserva',
    (value) => {
      expect(memberActionMeta(new Headers({ 'sec-fetch-mode': value })).secFetchMode).toBe(value);
    },
  );

  it.each(['nested-navigate', 'cors, navigate', 'none', 'cross-site', ''])(
    'OPS-020: sec-fetch-mode %j fuori dall’elenco noto → null',
    (value) => {
      expect(memberActionMeta(new Headers({ 'sec-fetch-mode': value })).secFetchMode).toBeNull();
    },
  );

  it('OPS-020: i due sec-fetch-* si leggono ciascuno dal proprio header', () => {
    const headers = new Headers({ 'sec-fetch-site': 'navigate', 'sec-fetch-mode': 'cross-site' });
    expect(memberActionMeta(headers)).toMatchObject({ secFetchSite: null, secFetchMode: null });
  });

  it('OPS-020: lo user-agent si conserva così com’è', () => {
    const userAgent =
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';
    expect(memberActionMeta(new Headers({ 'user-agent': userAgent })).userAgent).toBe(userAgent);
  });
});
