import { createHash, randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { type CreateShopInput, createShopWithOwnerInvite } from '@/server/admin/create-shop';
import { closeDb } from '@/server/db/client';
import { DbError } from '@/server/db/errors';
import { getAppBoss, stopAppBoss } from '@/server/jobs/app-boss';
import { nominateAdmin } from '../../fixtures/admin';
import { createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import { deleteQueuedEmails, queuedEmails } from '../../fixtures/auth-flows';
import { captureConsole } from '../../fixtures/console';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { pgFailure } from '../../fixtures/db-failure';
import { deleteTestShops, shopAudit } from '../../fixtures/shops';

// La creazione di un negozio dal pannello (07 ADM-003 e ADM-010; 02 NEG-001, NEG-006 e §Funzioni di piattaforma; 03
// ACC-020; ADM-T01, nota (9) del piano): createShopWithOwnerInvite(adminId, input, meta) di
// src/server/admin/create-shop.ts, con l'input già controllato da checkCreateShopInput (il test unitario) e meta
// { ip, userAgent } della richiesta. In una sola transazione withNewShop (admin_create_shop, che rifiuta con 42501 chi
// non è amministratore): la riga di shops in stato trial con i dati dati, la riga di invitations del titolare (ruolo
// owner, invited_by = l'amministratore, 7 giorni, solo l'hash SHA-256 del token di 32 byte), e le righe del registro
// del negozio shop_created (object_type shop, object_id l'id del negozio) e member_invited (object_type invitation,
// object_id l'id dell'invito, after { email, role: 'owner', replaced: 0 }), entrambe con actor_type 'admin', l'utente
// amministratore, ip e user-agent. Dopo il commit l'email invitation all'indirizzo del titolare, con
// { shopName, roleLabel: 'Titolare' } nei dati e il link http://app.localhost:3000/invito/<token> solo nei segreti
// cifrati. Esiti: { ok: true, shopId, subdomain, emailQueued } oppure { ok: false, code: 'SUBDOMAIN_TAKEN' } con il
// sottodominio già usato (nessuna riga nuova, nessuna email). Se l'inserimento dell'invito fallisce non esiste nemmeno
// il negozio (l'errore risale); se l'email non si accoda il negozio e l'invito restano, emailQueued è false e il log ha
// la causa senza l'indirizzo (00 §4.2). Il guasto dell'invito è uno spy su pg.Client.prototype.query (la transazione
// usa una connessione presa dal pool), quello della coda uno spy su send dell'istanza pg-boss dell'app; si ripristinano
// in afterEach. In fase test il modulo non esiste: il file fallisce al caricamento.

vi.mock('@/server/jobs/app-boss', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/jobs/app-boss')>();
  return { ...actual, getAppBoss: vi.fn(actual.getAppBoss) };
});

const owner = () => rolePool('owner');
const createdUsers: TestUser[] = [];
const subdomains: string[] = [];
const ownerEmails: string[] = [];

const META = {
  ip: '198.51.100.42',
  userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
};
const INVITATION_SECONDS = 7 * 86_400;
const EXPIRY_TOLERANCE_SECONDS = 60;
const LINK = /^http:\/\/app\.localhost:3000\/invito\/([A-Za-z0-9_-]{43})$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const CAUSE = 'coda dei lavori non raggiungibile';

afterEach(() => {
  vi.mocked(getAppBoss).mockReset();
  vi.restoreAllMocks();
});

afterAll(async () => {
  const shops = await owner().query<{ id: string }>(
    'SELECT id::text AS id FROM public.shops WHERE subdomain = ANY($1::text[])',
    [subdomains],
  );
  await deleteTestShops(
    owner(),
    shops.rows.map((row) => row.id),
  );
  await deleteQueuedEmails([...ownerEmails, ...createdUsers.map((user) => user.email)]);
  await deleteTestUsers(
    owner(),
    createdUsers.map((user) => user.id),
  );
  await stopAppBoss();
  await closeDb();
  await closeRolePools();
});

async function newAdmin(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  createdUsers.push(user);
  await nominateAdmin(owner(), user.id);
  return user;
}

/** I dati di un negozio nuovo, con sottodominio e email del titolare casuali; `change` ne cambia alcuni. */
function shopInput(label: string, change: Partial<CreateShopInput> = {}): CreateShopInput {
  const suffix = randomBytes(4).toString('hex');
  const input: CreateShopInput = {
    name: `Bottega ${label}`,
    subdomain: `adm-t01-${label}-${suffix}`,
    ownerEmail: `titolare-${label}-${suffix}@prove.invalid`,
    legalName: null,
    vatNumber: null,
    taxCode: null,
    sdiCode: null,
    pec: null,
    address: null,
    isTest: false,
    ...change,
  };
  subdomains.push(input.subdomain);
  ownerEmails.push(input.ownerEmail);
  return input;
}

interface ShopRow {
  id: string;
  name: string;
  subdomain: string;
  status: string;
  legal_name: string | null;
  vat_number: string | null;
  tax_code: string | null;
  sdi_code: string | null;
  pec: string | null;
  address: unknown;
  is_test: boolean;
}

async function shopsWithSubdomain(subdomain: string): Promise<ShopRow[]> {
  const result = await owner().query<ShopRow>(
    `SELECT id::text AS id, name, subdomain, status, legal_name, vat_number, tax_code, sdi_code, pec, address, is_test
       FROM public.shops WHERE subdomain = $1`,
    [subdomain],
  );
  return result.rows;
}

interface InvitationRow {
  id: string;
  email: string;
  role: string;
  token_hash: string;
  invited_by: string;
  claimed_at: Date | null;
  accepted_at: Date | null;
  expires_in: number;
}

async function invitationsOf(shopId: string): Promise<InvitationRow[]> {
  const result = await owner().query<InvitationRow>(
    `SELECT id::text AS id, email, role, token_hash, invited_by, claimed_at, accepted_at,
            extract(epoch FROM expires_at - now())::float8 AS expires_in
       FROM public.invitations WHERE shop_id = $1::uuid ORDER BY created_at, id`,
    [shopId],
  );
  return result.rows;
}

/** Le invitazioni per email, in ogni negozio. */
async function invitationsForEmail(email: string): Promise<number> {
  const result = await owner().query('SELECT 1 FROM public.invitations WHERE email = $1', [email]);
  return result.rowCount ?? 0;
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

type QueryMethod = (this: Client, ...args: unknown[]) => unknown;

/** Testo della chiamata di pg.Client.prototype.query: (testo, …) oppure ({ text, … }, …). */
function textOf(args: readonly unknown[]): string {
  const [first] = args;
  if (typeof first === 'string') return first;
  if (typeof first === 'object' && first !== null && typeof (first as { text?: unknown }).text === 'string') {
    return (first as { text: string }).text;
  }
  return '';
}

/** Rifiuta con un errore di PostgreSQL il primo INSERT in invitations; le altre query vanno avanti. */
function failInvitationInsert(): () => number {
  const original = Client.prototype.query as unknown as QueryMethod;
  let rejected = 0;
  vi.spyOn(Client.prototype, 'query').mockImplementation(function (this: Client, ...args: unknown[]) {
    if (rejected === 0 && /insert\s+into\s+(public\.)?"?invitations"?/i.test(textOf(args))) {
      rejected += 1;
      const callback = args.find((arg): arg is (error: Error) => void => typeof arg === 'function');
      if (callback !== undefined) {
        process.nextTick(() => callback(pgFailure()));
        return undefined;
      }
      return Promise.reject(pgFailure());
    }
    return original.apply(this, args);
  } as never);
  return () => rejected;
}

describe('createShopWithOwnerInvite', () => {
  it('ADM-003 ADM-010: crea in una transazione il negozio trial, l’invito owner a 7 giorni e le righe shop_created e member_invited con actor_type admin, poi accoda l’email d’invito con il link nei segreti', async () => {
    const admin = await newAdmin('crea-negozio');
    const input = shopInput('completo', {
      legalName: 'Bottega Rossi S.r.l.',
      vatNumber: '01234567890',
      taxCode: 'RSSMRA80A01H501U',
      sdiCode: 'ABC1234',
      pec: 'bottega.rossi@pec.example.it',
      address: { street: 'Via Roma 1', city: 'Milano', zip: '20100', province: 'MI', country: 'IT' },
    });
    const result = await createShopWithOwnerInvite(admin.id, input, META);
    expect(result).toEqual({ ok: true, shopId: expect.any(String), subdomain: input.subdomain, emailQueued: true });
    if (!result.ok) return;

    expect(await shopsWithSubdomain(input.subdomain)).toEqual([
      {
        id: result.shopId,
        name: input.name,
        subdomain: input.subdomain,
        status: 'trial',
        legal_name: 'Bottega Rossi S.r.l.',
        vat_number: '01234567890',
        tax_code: 'RSSMRA80A01H501U',
        sdi_code: 'ABC1234',
        pec: 'bottega.rossi@pec.example.it',
        address: { street: 'Via Roma 1', city: 'Milano', zip: '20100', province: 'MI', country: 'IT' },
        is_test: false,
      },
    ]);

    const invitations = await invitationsOf(result.shopId);
    expect(invitations).toHaveLength(1);
    const invitation = invitations[0]!;
    expect(invitation).toMatchObject({
      email: input.ownerEmail,
      role: 'owner',
      invited_by: admin.id,
      token_hash: expect.stringMatching(SHA256_HEX),
      claimed_at: null,
      accepted_at: null,
    });
    expect(invitation.expires_in).toBeGreaterThan(INVITATION_SECONDS - EXPIRY_TOLERANCE_SECONDS);
    expect(invitation.expires_in).toBeLessThanOrEqual(INVITATION_SECONDS);

    const audit = await shopAudit(owner(), result.shopId);
    expect(audit.map((row) => row.action).sort()).toEqual(['member_invited', 'shop_created']);
    const created = audit.find((row) => row.action === 'shop_created');
    expect(created).toMatchObject({
      actor_type: 'admin',
      actor_user_id: admin.id,
      object_type: 'shop',
      object_id: result.shopId,
      ip: META.ip,
      user_agent: META.userAgent,
    });
    const invited = audit.find((row) => row.action === 'member_invited');
    expect(invited).toMatchObject({
      actor_type: 'admin',
      actor_user_id: admin.id,
      object_type: 'invitation',
      object_id: invitation.id,
      after: { email: input.ownerEmail, role: 'owner', replaced: 0 },
      ip: META.ip,
      user_agent: META.userAgent,
    });

    const emails = await queuedEmails(input.ownerEmail, 'invitation');
    expect(emails).toHaveLength(1);
    expect(emails[0]!.data).toEqual({ shopName: input.name, roleLabel: 'Titolare' });
    expect(emails[0]!.secrets).toEqual({ link: expect.stringMatching(LINK) });
    const token = LINK.exec(emails[0]!.secrets!.link as string)![1]!;
    expect(sha256(token)).toBe(invitation.token_hash);
    expect(JSON.stringify(audit), 'il token non è nel registro').not.toContain(token);
    expect(JSON.stringify(emails[0]!.data), 'il token non è nei dati in chiaro').not.toContain(token);
  });

  it('ADM-003: con i soli dati obbligatori i dati fiscali e l’indirizzo restano nulli; isTest true crea un negozio di prova', async () => {
    const admin = await newAdmin('crea-prova');
    const plain = shopInput('minimo');
    const first = await createShopWithOwnerInvite(admin.id, plain, META);
    expect(first.ok).toBe(true);
    expect(await shopsWithSubdomain(plain.subdomain)).toMatchObject([
      { legal_name: null, vat_number: null, tax_code: null, sdi_code: null, pec: null, address: null, is_test: false },
    ]);
    const test = shopInput('prova', { isTest: true });
    expect((await createShopWithOwnerInvite(admin.id, test, META)).ok).toBe(true);
    expect(await shopsWithSubdomain(test.subdomain)).toMatchObject([{ status: 'trial', is_test: true }]);
  });

  it('ADM-003: con un sottodominio già usato restituisce SUBDOMAIN_TAKEN senza un secondo negozio, senza invito e senza email', async () => {
    const admin = await newAdmin('crea-doppio');
    const input = shopInput('doppio');
    expect((await createShopWithOwnerInvite(admin.id, input, META)).ok).toBe(true);
    const again = shopInput('doppio-2', { subdomain: input.subdomain });
    expect(await createShopWithOwnerInvite(admin.id, again, META)).toEqual({ ok: false, code: 'SUBDOMAIN_TAKEN' });
    expect(await shopsWithSubdomain(input.subdomain)).toHaveLength(1);
    expect(await invitationsForEmail(again.ownerEmail)).toBe(0);
    expect(await queuedEmails(again.ownerEmail, 'invitation')).toEqual([]);
  });

  it('ADM-003: se l’inserimento dell’invito fallisce non esiste nemmeno il negozio, né righe di registro, né email', async () => {
    const admin = await newAdmin('crea-guasto');
    const input = shopInput('guasto');
    const rejected = failInvitationInsert();
    await expect(createShopWithOwnerInvite(admin.id, input, META)).rejects.toBeInstanceOf(Error);
    expect(rejected(), 'il guasto è scattato').toBe(1);
    vi.restoreAllMocks();
    expect(await shopsWithSubdomain(input.subdomain)).toEqual([]);
    expect(await invitationsForEmail(input.ownerEmail)).toBe(0);
    expect(await queuedEmails(input.ownerEmail, 'invitation')).toEqual([]);
  });

  it('ADM-003 00§4.2: se l’email non si accoda il negozio e l’invito restano, emailQueued è false e il log ha la causa senza l’indirizzo', async () => {
    const admin = await newAdmin('crea-coda');
    const input = shopInput('coda');
    vi.spyOn(await getAppBoss(), 'send').mockRejectedValueOnce(
      new Error(`${CAUSE} (destinatario ${input.ownerEmail})`),
    );
    const { result, logged } = await captureConsole(() => createShopWithOwnerInvite(admin.id, input, META));
    expect(result).toEqual({ ok: true, shopId: expect.any(String), subdomain: input.subdomain, emailQueued: false });
    if (!result.ok) return;
    expect(await shopsWithSubdomain(input.subdomain)).toHaveLength(1);
    expect(await invitationsOf(result.shopId)).toHaveLength(1);
    expect(await queuedEmails(input.ownerEmail, 'invitation')).toEqual([]);
    expect(
      logged.errors.filter((line) => line.includes(CAUSE)),
      'una riga con la causa',
    ).toHaveLength(1);
    expect(logged.all.join('\n').toLowerCase(), 'nessuna riga con l’indirizzo').not.toContain(input.ownerEmail);
  });

  it('ADM-003 NEG-006: chiamata con un utente che non è amministratore (o con la nomina revocata) dà un DbError 42501 e il negozio non esiste', async () => {
    const plain = await createTestUser(owner(), 'crea-non-admin');
    createdUsers.push(plain);
    const input = shopInput('non-admin');
    const error = await createShopWithOwnerInvite(plain.id, input, META).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(DbError);
    expect(error).toMatchObject({ code: '42501' });
    expect(await shopsWithSubdomain(input.subdomain)).toEqual([]);
    expect(await queuedEmails(input.ownerEmail, 'invitation')).toEqual([]);
  });
});
