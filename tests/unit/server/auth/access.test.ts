import { APIError } from 'better-auth/api';
import {
  getAccessFallbackHTTPStatus,
  isHTTPAccessFallbackError,
} from 'next/dist/client/components/http-access-fallback/http-access-fallback';
import { getRedirectStatusCodeFromError, getURLFromRedirectError } from 'next/dist/client/components/redirect';
import { isRedirectError } from 'next/dist/client/components/redirect-error';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  decideShopAccess,
  denialApiError,
  denialResponse,
  isShopSlug,
  type MemberShop,
  type ShopAccessDecision,
  type ShopDenial,
  type ShopForUserRow,
  throwDenial,
} from '@/server/auth/access';
import { can, SHOP_ACTIONS, type ShopAction, type ShopRole } from '@/server/auth/permissions';

// Le funzioni pure di requireShopAccess (03 §requireShopAccess, passi 1, 3 e 4; ACC-003, ACC-010, 02 NEG-007 e
// §Instradamento, punto 7; ACC-T05, note (2), (3) e (10)(a) del piano), in src/server/auth/access.ts:
// - decideShopAccess({ rows, slug, sessionKind, action?, allowClosed? }): le righe sono quelle di shops_for_user();
//   scarta i ruoli che non sono in SHOP_ROLES (operator), cerca la riga con subdomain === slug (uguaglianza stretta: uno
//   slug che non è una stringa non trova nulla) → altrimenti not_found; poi, nell'ordine, ACC-003 (titolare in almeno
//   una delle righe rimaste, anche di un negozio closed, con una sessione né passkey né password_totp →
//   strong_auth_required), lo stato closed senza allowClosed → shop_closed, la matrice (solo con action) →
//   access_denied; altrimenti ok. Ogni rifiuto dopo la ricerca porta con sé il negozio trovato.
// - isShopSlug: il formato di NEG-001, [a-z0-9-]{3,40} senza trattino iniziale o finale (02 §Instradamento, punto 4).
// - denialResponse (route), denialApiError (endpoint di Better Auth) e throwDenial (pagine e azioni server): una sola
//   tabella dei rifiuti, con codice, messaggio italiano e stato uguali per route ed endpoint tranne unauthenticated
//   (404 NOT_FOUND nelle route, 401 UNAUTHORIZED in denialApiError); throwDenial usa le funzioni vere di
//   next/navigation, che qui si provano con __NEXT_EXPERIMENTAL_AUTH_INTERRUPTS impostata (forbidden() senza lancia
//   l'errore «experimental», nota (1)(h)), e gli esiti si leggono con gli aiuti di next/dist.
// In fase test i moduli src/server/auth/access.ts e src/server/auth/permissions.ts non esistono: il file fallisce al
// caricamento.

const ROSSI = { shop_id: '0193a1b2-0000-7000-8000-000000000001', name: 'Bottega Rossi', subdomain: 'bottega-rossi' };
const VERDI = {
  shop_id: '0193a1b2-0000-7000-8000-000000000002',
  name: 'Ferramenta Verdi',
  subdomain: 'ferramenta-verdi',
};
const BIANCHI = {
  shop_id: '0193a1b2-0000-7000-8000-000000000003',
  name: 'Libreria Bianchi',
  subdomain: 'libreria-bianchi',
};

type Shop = typeof ROSSI;

function row(shop: Shop, role: string, status = 'trial'): ShopForUserRow {
  return { ...shop, role, status };
}

/** Il negozio che la decisione restituisce per la riga data. */
function memberShop(found: ShopForUserRow): MemberShop {
  return {
    shopId: found.shop_id,
    name: found.name,
    subdomain: found.subdomain,
    role: found.role as ShopRole,
    status: found.status,
  };
}

interface DecisionCase {
  label: string;
  rows: ShopForUserRow[];
  slug: unknown;
  sessionKind: string;
  action?: ShopAction;
  allowClosed?: boolean;
  expected: 'ok' | ShopDenial;
}

/** La decisione attesa: il negozio trovato è la riga con subdomain uguale allo slug. */
function expectedDecision({ rows, slug, expected }: DecisionCase): ShopAccessDecision {
  if (expected === 'not_found') return { ok: false, denial: 'not_found' };
  const found = rows.find((candidate) => candidate.subdomain === slug);
  if (found === undefined) throw new Error('caso di prova senza il negozio chiesto fra le righe');
  if (expected === 'ok') return { ok: true, shop: memberShop(found) };
  return { ok: false, denial: expected, shop: memberShop(found) } as ShopAccessDecision;
}

function decide({ rows, slug, sessionKind, action, allowClosed }: DecisionCase): ShopAccessDecision {
  return decideShopAccess({
    rows,
    slug: slug as string,
    sessionKind,
    ...(action === undefined ? {} : { action }),
    ...(allowClosed === undefined ? {} : { allowClosed }),
  });
}

// --- NEG-007: il negozio si trova solo fra le membership attive, e operator non conta ---
const NOT_FOUND_CASES: DecisionCase[] = [
  {
    label: 'nessuna riga (utente senza negozi)',
    rows: [],
    slug: 'bottega-rossi',
    sessionKind: 'password',
    expected: 'not_found',
  },
  {
    label: 'slug assente fra le righe (membro di altri negozi)',
    rows: [row(VERDI, 'manager'), row(BIANCHI, 'accountant')],
    slug: 'bottega-rossi',
    sessionKind: 'password',
    expected: 'not_found',
  },
  {
    label: 'membership operator sul negozio chiesto',
    rows: [row(ROSSI, 'operator')],
    slug: 'bottega-rossi',
    sessionKind: 'passkey',
    expected: 'not_found',
  },
  {
    label: 'membership operator sul negozio chiesto e responsabile di un altro',
    rows: [row(ROSSI, 'operator'), row(VERDI, 'manager')],
    slug: 'bottega-rossi',
    sessionKind: 'password_totp',
    expected: 'not_found',
  },
  {
    label: 'ruolo sconosciuto sul negozio chiesto',
    rows: [row(ROSSI, 'superuser')],
    slug: 'bottega-rossi',
    sessionKind: 'passkey',
    expected: 'not_found',
  },
  {
    label:
      'titolare di un altro negozio con sessione password che chiede un negozio non suo (prima la ricerca, poi ACC-003)',
    rows: [row(VERDI, 'owner')],
    slug: 'bottega-rossi',
    sessionKind: 'password',
    expected: 'not_found',
  },
  {
    label: 'operator sul negozio chiesto e titolare di un altro, con sessione password',
    rows: [row(ROSSI, 'operator'), row(VERDI, 'owner')],
    slug: 'bottega-rossi',
    sessionKind: 'password',
    expected: 'not_found',
  },
  {
    label: 'slug con le maiuscole (uguaglianza stretta)',
    rows: [row(ROSSI, 'manager')],
    slug: 'Bottega-Rossi',
    sessionKind: 'password',
    expected: 'not_found',
  },
  {
    label: 'slug che non è una stringa: un elenco con lo slug',
    rows: [row(ROSSI, 'manager')],
    slug: ['bottega-rossi'],
    sessionKind: 'password',
    expected: 'not_found',
  },
  {
    label: 'slug che non è una stringa: un oggetto String',
    rows: [row(ROSSI, 'manager')],
    slug: new String('bottega-rossi'),
    sessionKind: 'password',
    expected: 'not_found',
  },
  {
    label: 'slug che non è una stringa: undefined',
    rows: [row(ROSSI, 'manager')],
    slug: undefined,
    sessionKind: 'password',
    expected: 'not_found',
  },
  {
    label: 'negozio di cui non si è membri, con allowClosed e un altro negozio closed fra le righe',
    rows: [row(VERDI, 'accountant', 'closed')],
    slug: 'bottega-rossi',
    sessionKind: 'password',
    allowClosed: true,
    expected: 'not_found',
  },
];

// --- ACC-003: un titolare, in qualunque negozio, entra solo con una sessione forte ---
const STRONG_AUTH_CASES: DecisionCase[] = [
  {
    label: 'titolare con sessione password',
    rows: [row(ROSSI, 'owner')],
    slug: 'bottega-rossi',
    sessionKind: 'password',
    expected: 'strong_auth_required',
  },
  {
    label: 'titolare con sessione password_totp',
    rows: [row(ROSSI, 'owner')],
    slug: 'bottega-rossi',
    sessionKind: 'password_totp',
    expected: 'ok',
  },
  {
    label: 'titolare con sessione passkey',
    rows: [row(ROSSI, 'owner')],
    slug: 'bottega-rossi',
    sessionKind: 'passkey',
    expected: 'ok',
  },
  {
    label: 'titolare con sessione enrollment',
    rows: [row(ROSSI, 'owner')],
    slug: 'bottega-rossi',
    sessionKind: 'enrollment',
    expected: 'strong_auth_required',
  },
  {
    label: 'titolare con un tipo di sessione sconosciuto',
    rows: [row(ROSSI, 'owner')],
    slug: 'bottega-rossi',
    sessionKind: 'magic',
    expected: 'strong_auth_required',
  },
  {
    label: 'responsabile del negozio chiesto e titolare di un solo negozio closed, con sessione password',
    rows: [row(ROSSI, 'manager'), row(VERDI, 'owner', 'closed')],
    slug: 'bottega-rossi',
    sessionKind: 'password',
    expected: 'strong_auth_required',
  },
  {
    label: 'contabile del negozio chiesto e titolare di un altro negozio aperto, con sessione password',
    rows: [row(ROSSI, 'accountant'), row(BIANCHI, 'owner', 'active')],
    slug: 'bottega-rossi',
    sessionKind: 'password',
    expected: 'strong_auth_required',
  },
  {
    label: 'responsabile del negozio chiesto e titolare di un negozio closed, con sessione passkey',
    rows: [row(ROSSI, 'manager'), row(VERDI, 'owner', 'closed')],
    slug: 'bottega-rossi',
    sessionKind: 'passkey',
    expected: 'ok',
  },
  {
    label: 'responsabile con sessione password (nessun titolare fra le righe)',
    rows: [row(ROSSI, 'manager'), row(VERDI, 'accountant')],
    slug: 'bottega-rossi',
    sessionKind: 'password',
    expected: 'ok',
  },
  {
    label: 'contabile con sessione password',
    rows: [row(ROSSI, 'accountant')],
    slug: 'bottega-rossi',
    sessionKind: 'password',
    expected: 'ok',
  },
  {
    label: 'responsabile con sessione password e operator in un altro negozio (operator non è titolare)',
    rows: [row(ROSSI, 'manager'), row(VERDI, 'operator')],
    slug: 'bottega-rossi',
    sessionKind: 'password',
    expected: 'ok',
  },
  {
    label: "titolare con sessione password e un'action permessa: prima ACC-003",
    rows: [row(ROSSI, 'owner')],
    slug: 'bottega-rossi',
    sessionKind: 'password',
    action: 'members.manage',
    expected: 'strong_auth_required',
  },
];

// --- 02 §Instradamento, punto 7: ordine ACC-003 → closed → matrice, e allowClosed ---
const CLOSED_CASES: DecisionCase[] = [
  {
    label: 'responsabile su un negozio closed senza allowClosed',
    rows: [row(ROSSI, 'manager', 'closed')],
    slug: 'bottega-rossi',
    sessionKind: 'password',
    expected: 'shop_closed',
  },
  {
    label: 'titolare con sessione password_totp su un negozio closed senza allowClosed',
    rows: [row(ROSSI, 'owner', 'closed')],
    slug: 'bottega-rossi',
    sessionKind: 'password_totp',
    expected: 'shop_closed',
  },
  {
    label: 'titolare con sessione password su un negozio closed: prima ACC-003',
    rows: [row(ROSSI, 'owner', 'closed')],
    slug: 'bottega-rossi',
    sessionKind: 'password',
    expected: 'strong_auth_required',
  },
  {
    label: 'titolare con sessione password su un negozio closed con allowClosed: prima ACC-003',
    rows: [row(ROSSI, 'owner', 'closed')],
    slug: 'bottega-rossi',
    sessionKind: 'password',
    allowClosed: true,
    action: 'data.export',
    expected: 'strong_auth_required',
  },
  {
    label: 'contabile su un negozio closed senza allowClosed, con action members.view (prima closed, poi la matrice)',
    rows: [row(ROSSI, 'accountant', 'closed')],
    slug: 'bottega-rossi',
    sessionKind: 'password',
    action: 'members.view',
    expected: 'shop_closed',
  },
  {
    label: 'contabile su un negozio closed con allowClosed, con action members.view (vale la matrice)',
    rows: [row(ROSSI, 'accountant', 'closed')],
    slug: 'bottega-rossi',
    sessionKind: 'password',
    action: 'members.view',
    allowClosed: true,
    expected: 'access_denied',
  },
  {
    label: 'titolare con sessione passkey su un negozio closed con allowClosed e data.export',
    rows: [row(ROSSI, 'owner', 'closed')],
    slug: 'bottega-rossi',
    sessionKind: 'passkey',
    action: 'data.export',
    allowClosed: true,
    expected: 'ok',
  },
  {
    label: 'contabile su un negozio closed con allowClosed e data.export',
    rows: [row(ROSSI, 'accountant', 'closed')],
    slug: 'bottega-rossi',
    sessionKind: 'password',
    action: 'data.export',
    allowClosed: true,
    expected: 'ok',
  },
  {
    label: 'responsabile su un negozio closed con allowClosed e data.export',
    rows: [row(ROSSI, 'manager', 'closed')],
    slug: 'bottega-rossi',
    sessionKind: 'password',
    action: 'data.export',
    allowClosed: true,
    expected: 'access_denied',
  },
  {
    label: 'responsabile su un negozio closed con allowClosed e senza action (la pagina di chiusura)',
    rows: [row(ROSSI, 'manager', 'closed')],
    slug: 'bottega-rossi',
    sessionKind: 'password',
    allowClosed: true,
    expected: 'ok',
  },
  {
    label: 'responsabile su un negozio closed con allowClosed: false',
    rows: [row(ROSSI, 'manager', 'closed')],
    slug: 'bottega-rossi',
    sessionKind: 'password',
    allowClosed: false,
    expected: 'shop_closed',
  },
  {
    label: 'responsabile su un negozio aperto con allowClosed',
    rows: [row(ROSSI, 'manager', 'active')],
    slug: 'bottega-rossi',
    sessionKind: 'password',
    allowClosed: true,
    expected: 'ok',
  },
  {
    label: 'responsabile su un negozio in prova (trial)',
    rows: [row(ROSSI, 'manager', 'trial')],
    slug: 'bottega-rossi',
    sessionKind: 'password',
    expected: 'ok',
  },
  {
    label: 'responsabile su un negozio active',
    rows: [row(ROSSI, 'manager', 'active')],
    slug: 'bottega-rossi',
    sessionKind: 'password',
    expected: 'ok',
  },
  {
    label: 'responsabile su un negozio suspended (solo closed porta alla pagina di chiusura)',
    rows: [row(ROSSI, 'manager', 'suspended')],
    slug: 'bottega-rossi',
    sessionKind: 'password',
    expected: 'ok',
  },
  {
    label: 'responsabile di un negozio aperto e contabile di uno closed: conta lo stato del negozio chiesto',
    rows: [row(ROSSI, 'manager', 'active'), row(VERDI, 'accountant', 'closed')],
    slug: 'bottega-rossi',
    sessionKind: 'password',
    expected: 'ok',
  },
];

// --- ACC-010: la matrice, solo con action ---
const MATRIX_CASES: DecisionCase[] = [
  {
    label: 'responsabile con members.view',
    rows: [row(ROSSI, 'manager')],
    slug: 'bottega-rossi',
    sessionKind: 'password',
    action: 'members.view',
    expected: 'ok',
  },
  {
    label: 'responsabile con members.manage',
    rows: [row(ROSSI, 'manager')],
    slug: 'bottega-rossi',
    sessionKind: 'password',
    action: 'members.manage',
    expected: 'access_denied',
  },
  {
    label: 'contabile con members.view',
    rows: [row(ROSSI, 'accountant')],
    slug: 'bottega-rossi',
    sessionKind: 'password',
    action: 'members.view',
    expected: 'access_denied',
  },
  {
    label: 'contabile con invoices.view',
    rows: [row(ROSSI, 'accountant')],
    slug: 'bottega-rossi',
    sessionKind: 'password',
    action: 'invoices.view',
    expected: 'ok',
  },
  {
    label: 'titolare con sessione passkey e members.manage',
    rows: [row(ROSSI, 'owner')],
    slug: 'bottega-rossi',
    sessionKind: 'passkey',
    action: 'members.manage',
    expected: 'ok',
  },
  {
    label: 'contabile senza action (basta essere membri attivi)',
    rows: [row(ROSSI, 'accountant')],
    slug: 'bottega-rossi',
    sessionKind: 'password',
    expected: 'ok',
  },
  {
    label:
      'titolare di un altro negozio, contabile di quello chiesto, con sessione passkey e members.manage: conta il ruolo nel negozio chiesto',
    rows: [row(ROSSI, 'accountant'), row(VERDI, 'owner')],
    slug: 'bottega-rossi',
    sessionKind: 'passkey',
    action: 'members.manage',
    expected: 'access_denied',
  },
];

describe('decideShopAccess', () => {
  it.each(NOT_FOUND_CASES)('NEG-007: $label → not_found', (testCase) => {
    expect(decide(testCase)).toEqual(expectedDecision(testCase));
  });

  it.each(STRONG_AUTH_CASES)('ACC-003: $label → $expected', (testCase) => {
    expect(decide(testCase)).toEqual(expectedDecision(testCase));
  });

  it.each(CLOSED_CASES)('02§Instradamento: $label → $expected', (testCase) => {
    expect(decide(testCase)).toEqual(expectedDecision(testCase));
  });

  it.each(MATRIX_CASES)('ACC-010: $label → $expected', (testCase) => {
    expect(decide(testCase)).toEqual(expectedDecision(testCase));
  });

  it('ACC-010: con action, su un negozio aperto e con una sessione forte, la decisione segue can() per ogni ruolo e azione', () => {
    for (const role of ['owner', 'manager', 'accountant'] as const) {
      for (const action of SHOP_ACTIONS) {
        const testCase: DecisionCase = {
          label: `${role} ${action}`,
          rows: [row(ROSSI, role, 'active')],
          slug: 'bottega-rossi',
          sessionKind: 'passkey',
          action,
          expected: can(role, action) ? 'ok' : 'access_denied',
        };
        expect(decide(testCase), testCase.label).toEqual(expectedDecision(testCase));
      }
    }
  });

  it('NEG-007: la funzione è pura: non cambia le righe ricevute', () => {
    const rows = [row(ROSSI, 'manager'), row(VERDI, 'owner', 'closed'), row(BIANCHI, 'operator')];
    const copy = structuredClone(rows);
    decideShopAccess({ rows, slug: 'bottega-rossi', sessionKind: 'password', action: 'members.manage' });
    decideShopAccess({ rows, slug: 'libreria-bianchi', sessionKind: 'passkey' });
    expect(rows).toEqual(copy);
  });
});

describe('isShopSlug', () => {
  it.each([
    ['abc', 'tre caratteri, il minimo'],
    ['bottega-rossi', 'lettere e un trattino'],
    ['a1-b2-c3', 'lettere, cifre e trattini'],
    ['123', 'solo cifre'],
    ['a'.repeat(40), 'quaranta caratteri, il massimo'],
  ])('NEG-007: %j è uno slug valido (%s)', (value) => {
    expect(isShopSlug(value)).toBe(true);
  });

  it.each([
    ['Bottega-Rossi', 'con le maiuscole'],
    ['BOTTEGA', 'tutto maiuscolo'],
    ['-bottega', 'con il trattino iniziale'],
    ['bottega-', 'con il trattino finale'],
    ['ab', 'due caratteri, troppo corto'],
    ['a'.repeat(41), 'quarantuno caratteri, troppo lungo'],
    ['', 'la stringa vuota'],
    ['bottega_rossi', 'con il trattino basso'],
    ['bottega.rossi', 'con un punto'],
    ['bottega rossi', 'con uno spazio'],
    ['..', 'due punti'],
    ['%2e%2e', 'una codifica percentuale'],
    ['bottega/rossi', 'con una barra'],
    ['negòzio', 'con una lettera accentata'],
    ['bottega-rossi\n', 'con un a capo finale'],
  ])('NEG-007: %j non è uno slug valido (%s)', (value) => {
    expect(isShopSlug(value)).toBe(false);
  });

  it('NEG-007: un valore che non è una stringa non è uno slug', () => {
    const values: unknown[] = [undefined, null, 123, true, {}, ['bottega-rossi'], new String('bottega-rossi')];
    for (const value of values) expect(isShopSlug(value), String(value)).toBe(false);
  });
});

interface DenialCase {
  denial: ShopDenial;
  label: string;
  status: number;
  code: string;
}

/** La tabella dei rifiuti per i route handler (nota (2)(g) del piano). */
const ROUTE_DENIALS: DenialCase[] = [
  { denial: 'not_found', label: 'negozio non trovato (NEG-007)', status: 404, code: 'NOT_FOUND' },
  { denial: 'unauthenticated', label: 'nessuna sessione valida, come senza negozio', status: 404, code: 'NOT_FOUND' },
  { denial: 'strong_auth_required', label: 'accesso forte (ACC-003)', status: 403, code: 'STRONG_AUTH_REQUIRED' },
  { denial: 'shop_closed', label: 'negozio closed (02§Instradamento)', status: 410, code: 'SHOP_CLOSED' },
  { denial: 'access_denied', label: 'matrice (ACC-010)', status: 403, code: 'ACCESS_DENIED' },
];

/** La tabella dei rifiuti per gli endpoint di Better Auth: come le route, tranne unauthenticated (401). */
const API_DENIALS: DenialCase[] = [
  { denial: 'not_found', label: 'negozio non trovato (NEG-007)', status: 404, code: 'NOT_FOUND' },
  { denial: 'unauthenticated', label: 'nessuna sessione valida', status: 401, code: 'UNAUTHORIZED' },
  { denial: 'strong_auth_required', label: 'accesso forte (ACC-003)', status: 403, code: 'STRONG_AUTH_REQUIRED' },
  { denial: 'shop_closed', label: 'negozio closed (02§Instradamento)', status: 410, code: 'SHOP_CLOSED' },
  { denial: 'access_denied', label: 'matrice (ACC-010)', status: 403, code: 'ACCESS_DENIED' },
];

async function responseBody(response: Response): Promise<{ code: unknown; message: unknown }> {
  return (await response.json()) as { code: unknown; message: unknown };
}

describe('denialResponse', () => {
  it.each(ROUTE_DENIALS)(
    '03§requireShopAccess: route, $denial, $label → $status $code con un messaggio',
    async ({ denial, status, code }) => {
      const response = denialResponse(denial);
      expect(response).toBeInstanceOf(Response);
      expect(response.status).toBe(status);
      expect(response.headers.get('content-type')).toMatch(/^application\/json/);
      const body = await responseBody(response);
      expect(body).toEqual({ code, message: expect.any(String) });
      expect(String(body.message).trim()).not.toBe('');
      expect(body.message).not.toBe(code);
    },
  );
});

describe('denialApiError', () => {
  it.each(API_DENIALS)(
    '03§requireShopAccess: endpoint di Better Auth, $denial, $label → $status $code con un messaggio',
    ({ denial, status, code }) => {
      const error = denialApiError(denial);
      expect(error).toBeInstanceOf(APIError);
      expect(error.statusCode).toBe(status);
      expect(error.body).toEqual({ code, message: expect.any(String) });
      const message = (error.body as { message: string }).message;
      expect(message.trim()).not.toBe('');
      expect(message).not.toBe(code);
    },
  );

  it('03§requireShopAccess: route ed endpoint di Better Auth hanno lo stesso codice e lo stesso messaggio, tranne unauthenticated', async () => {
    for (const denial of ['not_found', 'strong_auth_required', 'shop_closed', 'access_denied'] as const) {
      const response = denialResponse(denial);
      const error = denialApiError(denial);
      expect(error.statusCode, denial).toBe(response.status);
      expect(error.body, denial).toEqual(await responseBody(response));
    }
  });
});

/** L'errore lanciato dalla funzione, oppure undefined se non lancia. */
function caught(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
}

/** Indirizzo e stato di un redirect() di Next.js, oppure null se l'errore non è un redirect. */
function redirectOf(error: unknown): { url: string; status: number } | null {
  if (!isRedirectError(error)) return null;
  return { url: getURLFromRedirectError(error), status: getRedirectStatusCodeFromError(error) };
}

/** Lo stato di notFound(), forbidden() o unauthorized() di Next.js, oppure null. */
function accessFallbackStatus(error: unknown): number | null {
  return isHTTPAccessFallbackError(error) ? getAccessFallbackHTTPStatus(error) : null;
}

describe('throwDenial', () => {
  beforeAll(() => {
    vi.stubEnv('__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS', 'true');
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it('NEG-007: not_found → notFound() (404), non un redirect', () => {
    const error = caught(() => throwDenial('not_found', 'bottega-rossi'));
    expect(accessFallbackStatus(error)).toBe(404);
    expect(redirectOf(error)).toBeNull();
  });

  it('03§requireShopAccess: unauthenticated → redirect 307 a /accedi con next = encodeURIComponent("/n/<slug>")', () => {
    const error = caught(() => throwDenial('unauthenticated', 'bottega-rossi'));
    expect(redirectOf(error)).toEqual({ url: '/accedi?next=%2Fn%2Fbottega-rossi', status: 307 });
    expect(accessFallbackStatus(error)).toBeNull();
  });

  it('ACC-003: strong_auth_required → redirect 307 a /attiva-accesso con next = encodeURIComponent("/n/<slug>")', () => {
    const error = caught(() => throwDenial('strong_auth_required', 'ferramenta-verdi'));
    expect(redirectOf(error)).toEqual({ url: '/attiva-accesso?next=%2Fn%2Fferramenta-verdi', status: 307 });
    expect(accessFallbackStatus(error)).toBeNull();
  });

  it('02§Instradamento: shop_closed → redirect 307 a /n/<slug>/chiuso', () => {
    const error = caught(() => throwDenial('shop_closed', 'libreria-bianchi'));
    expect(redirectOf(error)).toEqual({ url: '/n/libreria-bianchi/chiuso', status: 307 });
    expect(accessFallbackStatus(error)).toBeNull();
  });

  it('ACC-010: access_denied → forbidden() (403), non un redirect', () => {
    const error = caught(() => throwDenial('access_denied', 'bottega-rossi'));
    expect(accessFallbackStatus(error)).toBe(403);
    expect(redirectOf(error)).toBeNull();
  });

  // OPS-T08 (03, nota (2) di ACC-T05, corretta; 08, note del piano di OPS-T08, decisione 11): le pagine /esporta e
  // /registro passano a requireShopAccess l'opzione loginNext ('/esporta' o '/registro'), che throwDenial riceve come
  // terzo argomento e aggiunge al next del login e dell'attivazione, così il collegamento dell'email «esportazione
  // pronta» riporta alla pagina dopo l'accesso. Gli altri rifiuti non cambiano.
  it.each(['/esporta', '/registro'] as const)(
    'OPS-030 OPS-022: con loginNext %s il next del login e dell’attivazione è /n/<slug> seguito da loginNext, codificato',
    (loginNext) => {
      expect(redirectOf(caught(() => throwDenial('unauthenticated', 'bottega-rossi', loginNext)))).toEqual({
        url: `/accedi?next=${encodeURIComponent(`/n/bottega-rossi${loginNext}`)}`,
        status: 307,
      });
      expect(redirectOf(caught(() => throwDenial('strong_auth_required', 'bottega-rossi', loginNext)))).toEqual({
        url: `/attiva-accesso?next=${encodeURIComponent(`/n/bottega-rossi${loginNext}`)}`,
        status: 307,
      });
      expect(redirectOf(caught(() => throwDenial('shop_closed', 'bottega-rossi', loginNext)))).toEqual({
        url: '/n/bottega-rossi/chiuso',
        status: 307,
      });
      expect(accessFallbackStatus(caught(() => throwDenial('access_denied', 'bottega-rossi', loginNext)))).toBe(403);
      expect(accessFallbackStatus(caught(() => throwDenial('not_found', 'bottega-rossi', loginNext)))).toBe(404);
    },
  );

  it('03§requireShopAccess: il next porta lo slug ricevuto, codificato con encodeURIComponent', () => {
    for (const slug of ['abc', 'a1-b2-c3', 'a'.repeat(40)]) {
      expect(redirectOf(caught(() => throwDenial('unauthenticated', slug))), slug).toEqual({
        url: `/accedi?next=${encodeURIComponent(`/n/${slug}`)}`,
        status: 307,
      });
      expect(redirectOf(caught(() => throwDenial('strong_auth_required', slug))), slug).toEqual({
        url: `/attiva-accesso?next=${encodeURIComponent(`/n/${slug}`)}`,
        status: 307,
      });
    }
  });
});
