import {
  isHTTPAccessFallbackError,
  getAccessFallbackHTTPStatus,
} from 'next/dist/client/components/http-access-fallback/http-access-fallback';
import { createElement, Fragment, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { platform } from '@/config/platform';
import { GET as downloadGET } from '@/app/x-gestione/[slug]/api/invoices/[id]/download/route';
import InvoicesPage from '@/app/x-gestione/[slug]/fatture/page';
import { closeDb } from '@/server/db/client';
import { stopAppBoss } from '@/server/jobs/app-boss';
import { APP_HOST, createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import { changeSession, deleteQueuedEmails, signIn } from '../../fixtures/auth-flows';
import { closeRolePools, rolePool } from '../../fixtures/db';
import {
  closeInvoiceFilesClient,
  deleteObjectsEverywhere,
  expectedInvoiceKey,
  writeObject,
} from '../../fixtures/invoice-files';
import { insertSdiInvoice } from '../../fixtures/sdi-invoices';
import {
  addShopMember,
  addShopOwner,
  createTestShop,
  deleteTestShops,
  shopAudit,
  type TestMembershipRole,
  type TestShop,
} from '../../fixtures/shops';

// La pagina /n/<slug>/fatture e la route GET /n/<slug>/api/invoices/<id>/download (05 §Endpoint; 03 ACC-010; BIL-016;
// note del piano di BIL-T11, decisioni 15 e 16). Si provano la pagina vera, chiamata come funzione e disegnata con
// renderToStaticMarkup (next/headers sostituito come in billing-pages.test.ts), e la route vera con una Request. Il
// fornitore dell'app è quello delle variabili dei test, SDI_PROVIDER=fake: il suo downloadDocument è senza stato
// (PDF fittizio con il providerId; «fake-missing…» non c'è più, «fake-error…» dà un errore del fornitore).
// Il contratto:
// - entrambe chiamano requireShopAccess(slug, { action: 'invoices.view' }): titolare e contabile sì; il responsabile
//   riceve 403 (forbidden() nella pagina, ACCESS_DENIED nella route) con la riga access_denied su invoices.view;
// - la pagina ha in cima il banner di fatturazione (03, ogni pagina nuova del gestionale), <h1>Fatture</h1> e un elenco
//   delle sole righe sent e accepted del negozio, dalla più recente (issued_at): numero, data di emissione (la data del
//   documento, document_date, gg/mm/aaaa: la stessa del PDF e del nome del file, non l'ora d'invio issued_at; piano
//   rivisto di BIL-T11, R11), tipo («Fattura», «Nota di credito»), importo bollo compreso (euro it-IT), stato («Inviata», «Consegnata»),
//   sorgente («Abbonamento {{PRODOTTO}}») e il collegamento al download; senza righe dice «Nessuna fattura»;
// - la route rilegge la riga nel contesto del negozio: un'altra riga (di un altro negozio, in un altro stato, un id che
//   non esiste o non è un uuid) → 404; poi (piano rivisto di BIL-T11, R4) restituisce il PDF salvato nell'archivio
//   della piattaforma (platform/invoices/<anno>/<id>.pdf, sull'emulatore S3 delle variabili dei test) se la riga ha
//   files_saved_at e il file c'è, altrimenti lo chiede al fornitore; Content-Disposition attachment con il nome
//   fattura-<numero>-<data>.pdf o nota-di-credito-<numero>-<data>.pdf; un documento che non c'è né nell'archivio né
//   presso il fornitore → 404 DOCUMENT_NOT_AVAILABLE; un altro errore del fornitore → 502 PROVIDER_ERROR, dell'archivio
//   → 502 STORAGE_ERROR; nessuna riga di registro (è una lettura). L'errore dell'archivio si provoca qui sostituendo
//   getObject di src/server/storage/objects.ts con una versione che, a richiesta, rifiuta come un archivio guasto.

const storageFailure = vi.hoisted(() => ({ next: false }));

vi.mock('@/server/storage/objects', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/server/storage/objects')>();
  const { StorageError } = await import('@/server/storage/delete-all-versions');
  return {
    ...original,
    getObject: async (...args: Parameters<typeof original.getObject>) => {
      if (storageFailure.next) {
        storageFailure.next = false;
        throw new StorageError('get', 'SlowDown');
      }
      return original.getObject(...args);
    },
  };
});

const requestStore = await vi.hoisted(async () => {
  const { AsyncLocalStorage } = await import('node:async_hooks');
  return new AsyncLocalStorage<Headers>();
});

vi.mock('next/headers', () => ({
  headers: async () => {
    const current = requestStore.getStore();
    if (current === undefined) throw new Error('headers() fuori dalla richiesta di prova');
    return current;
  },
}));

const owner = () => rolePool('owner');
const APP = `http://${APP_HOST}`;
const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
const IP = '198.51.100.64';
const createdUsers: TestUser[] = [];
const createdShopIds: string[] = [];
const writtenKeys: string[] = [];

beforeAll(() => {
  vi.stubEnv('__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS', 'true');
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await deleteObjectsEverywhere(writtenKeys);
  closeInvoiceFilesClient();
  await deleteTestShops(owner(), createdShopIds);
  await deleteTestUsers(
    owner(),
    createdUsers.map((user) => user.id),
  );
  await deleteQueuedEmails(createdUsers.map((user) => user.email));
  await stopAppBoss();
  await closeDb();
  await closeRolePools();
});

interface Member {
  user: TestUser;
  cookie: string;
}

async function newShop(label: string): Promise<TestShop> {
  const shop = await createTestShop(owner(), label);
  createdShopIds.push(shop.id);
  return shop;
}

/**
 * OPS-T11 (08 OPS-048): un titolare di sfondo, un altro utente senza sessione, che ha accettato le condizioni correnti
 * (addShopOwner). Senza, un negozio non closed con il solo responsabile o contabile è bloccato dal controllo delle
 * condizioni, che si prova in terms-access.test.ts.
 */
async function acceptingOwner(shop: TestShop): Promise<void> {
  const user = await createTestUser(owner(), 'sfondo-titolare');
  createdUsers.push(user);
  await addShopOwner(owner(), shop.id, user.id);
}

async function newMember(shop: TestShop, label: string, role: TestMembershipRole): Promise<Member> {
  const user = await createTestUser(owner(), label);
  createdUsers.push(user);
  if (role === 'owner') await addShopOwner(owner(), shop.id, user.id);
  else await addShopMember(owner(), shop.id, user.id, role);
  const { cookie } = await signIn(user);
  await changeSession(owner(), cookie, { kind: 'password_totp', authenticatedSecondsAgo: 0 });
  return { user, cookie };
}

function requestHeaders(cookie: string, mode: 'navigate' | 'cors'): Headers {
  return new Headers({
    host: APP_HOST,
    cookie,
    'user-agent': USER_AGENT,
    'x-forwarded-for': IP,
    'sec-fetch-site': 'same-origin',
    'sec-fetch-mode': mode,
  });
}

type PageComponent = (props: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) => Promise<ReactNode>;

const invoicesPage = InvoicesPage as unknown as PageComponent;

/** La pagina disegnata nella richiesta del membro: l'HTML, oppure lo stato HTTP di forbidden(). */
async function openPage(shop: TestShop, member: Member): Promise<{ html: string } | { status: number }> {
  try {
    const html = await requestStore.run(requestHeaders(member.cookie, 'navigate'), async () => {
      const node = await invoicesPage({
        params: Promise.resolve({ slug: shop.subdomain }),
        searchParams: Promise.resolve({}),
      });
      return renderToStaticMarkup(createElement(Fragment, null, node));
    });
    return { html };
  } catch (error) {
    if (isHTTPAccessFallbackError(error)) return { status: getAccessFallbackHTTPStatus(error) };
    throw error;
  }
}

async function htmlOf(shop: TestShop, member: Member): Promise<string> {
  const result = await openPage(shop, member);
  if (!('html' in result)) throw new Error(`Pagina non disegnata: ${JSON.stringify(result)}`);
  return result.html;
}

async function download(shop: TestShop, member: Member, id: string) {
  const request = new Request(`${APP}/n/${shop.subdomain}/api/invoices/${id}/download`, {
    method: 'GET',
    headers: requestHeaders(member.cookie, 'navigate'),
  });
  return downloadGET(request, { params: Promise.resolve({ slug: shop.subdomain, id }) });
}

/** L'importo come lo scrive la pagina (euro it-IT: «80,00 €», con lo spazio indivisibile). */
const euro = (cents: number) => new RegExp(`${(cents / 100).toFixed(2).replace('.', ',')}\\s€`, 'u');

describe('pagina /n/<slug>/fatture (ACC-010, BIL-016)', () => {
  it('BIL-016 ACC-010: il titolare vede le sole fatture e note di credito sent e accepted del negozio, dalla più recente, con numero, data del documento, tipo, importo bollo compreso, stato, sorgente e collegamento al download', async () => {
    const shop = await newShop('fa-elenco');
    const other = await newShop('fa-altro');
    const titolare = await newMember(shop, 'fa-el-tit', 'owner');
    const older = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: 'in_fa_vecchia',
      status: 'accepted',
      providerId: 'fake-fa-1',
      amountCents: 8000,
      bolloCents: 200,
      documentDate: '2026-12-15',
      issuedAt: new Date('2026-12-15T09:00:00Z'),
    });
    const newer = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: 'in_fa_vecchia',
      kind: 'credit_note',
      refundId: 're_fa_1',
      status: 'sent',
      providerId: 'fake-fa-2',
      amountCents: 3000,
      documentDate: '2026-12-16',
      issuedAt: new Date('2026-12-16T10:00:00Z'),
    });
    const hidden = await Promise.all(
      (['queued', 'error', 'rejected'] as const).map((status, index) =>
        insertSdiInvoice(owner(), { shopId: shop.id, stripeInvoiceId: `in_fa_nascosta_${index}`, status }),
      ),
    );
    const foreign = await insertSdiInvoice(owner(), {
      shopId: other.id,
      stripeInvoiceId: 'in_fa_altro',
      status: 'accepted',
      providerId: 'fake-fa-3',
    });

    const html = await htmlOf(shop, titolare);
    expect(html).toContain('<h1>Fatture</h1>');
    const link = (id: string) => `/n/${shop.subdomain}/api/invoices/${id}/download`;
    expect(html).toContain(link(older.id));
    expect(html).toContain(link(newer.id));
    for (const row of [...hidden, foreign]) expect(html).not.toContain(row.id);
    expect(html.indexOf(link(newer.id))).toBeLessThan(html.indexOf(link(older.id)));
    expect(html).toContain(older.documentNumber);
    expect(html).toContain(newer.documentNumber);
    expect(html).toContain('15/12/2026');
    expect(html).toContain('16/12/2026');
    expect(html).toContain('Fattura');
    expect(html).toContain('Nota di credito');
    expect(html).toMatch(euro(8000));
    expect(html).toMatch(euro(3000));
    expect(html).toContain('Consegnata');
    expect(html).toContain('Inviata');
    expect(html).toContain(`Abbonamento ${platform.productName}`);
  });

  it('BIL-016: la data mostrata è quella del documento, non l’ora d’invio: un documento del 31/12/2026 inviato il 02/01/2027 dice 31/12/2026 (R11)', async () => {
    const shop = await newShop('fa-data');
    const titolare = await newMember(shop, 'fa-da-tit', 'owner');
    await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: 'in_fa_capodanno',
      status: 'accepted',
      providerId: 'fake-fa-capodanno',
      documentDate: '2026-12-31',
      issuedAt: new Date('2027-01-02T09:00:00Z'),
    });
    const html = await htmlOf(shop, titolare);
    expect(html).toContain('31/12/2026');
    expect(html).not.toContain('02/01/2027');
  });

  it('ACC-010: il contabile vede la pagina; senza righe dice «Nessuna fattura»', async () => {
    const shop = await newShop('fa-vuota');
    await acceptingOwner(shop);
    const contabile = await newMember(shop, 'fa-vu-con', 'accountant');
    const html = await htmlOf(shop, contabile);
    expect(html).toContain('<h1>Fatture</h1>');
    expect(html).toContain('Nessuna fattura');
  });

  it('ACC-010: il responsabile riceve 403 (forbidden) e la riga access_denied su invoices.view', async () => {
    const shop = await newShop('fa-resp');
    await acceptingOwner(shop);
    const responsabile = await newMember(shop, 'fa-re-res', 'manager');
    expect(await openPage(shop, responsabile)).toEqual({ status: 403 });
    expect(await shopAudit(owner(), shop.id, ['access_denied'])).toEqual([
      expect.objectContaining({
        actor_user_id: responsabile.user.id,
        object_type: 'permission',
        object_id: 'invoices.view',
      }),
    ]);
  });

  it('BIL-016: in cima alla pagina c’è il banner di fatturazione, come in ogni pagina del gestionale (03)', async () => {
    const shop = await newShop('fa-banner');
    const titolare = await newMember(shop, 'fa-ba-tit', 'owner');
    await owner().query(
      `UPDATE public.shops SET status = 'payment_failed', grace_started_at = now(), status_changed_at = now()
        WHERE id = $1::uuid`,
      [shop.id],
    );
    const html = await htmlOf(shop, titolare);
    const banner = html.indexOf('aria-label="Avviso sul pagamento"');
    expect(banner).toBeGreaterThanOrEqual(0);
    expect(banner).toBeLessThan(html.indexOf('<h1>Fatture</h1>'));
  });
});

describe('route GET /n/<slug>/api/invoices/<id>/download (ACC-010, BIL-016)', () => {
  it.each(['owner', 'accountant'] as const)(
    'BIL-016 ACC-010: per %s restituisce il documento del fornitore (PDF fittizio) con Content-Disposition attachment, senza righe di registro',
    async (role) => {
      const shop = await newShop(`fd-${role.slice(0, 5)}`);
      await acceptingOwner(shop);
      const member = await newMember(shop, `fd-${role.slice(0, 4)}-m`, role);
      const row = await insertSdiInvoice(owner(), {
        shopId: shop.id,
        stripeInvoiceId: `in_fd_${role}`,
        status: 'accepted',
        providerId: `fake-fd-${role}`,
      });
      const auditBefore = (await shopAudit(owner(), shop.id)).length;
      const response = await download(shop, member, row.id);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('application/pdf');
      expect(response.headers.get('content-disposition')).toBe(
        `attachment; filename="fattura-${row.documentNumber}-${row.documentDate}.pdf"`,
      );
      const body = Buffer.from(await response.arrayBuffer()).toString('latin1');
      expect(body.startsWith('%PDF-')).toBe(true);
      expect(body).toContain(`fake-fd-${role}`);
      expect((await shopAudit(owner(), shop.id)).length).toBe(auditBefore);
    },
  );

  it('ACC-010: il responsabile riceve 403 ACCESS_DENIED con la riga access_denied su invoices.view', async () => {
    const shop = await newShop('fd-resp');
    await acceptingOwner(shop);
    const responsabile = await newMember(shop, 'fd-re-res', 'manager');
    const row = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: 'in_fd_resp',
      status: 'accepted',
      providerId: 'fake-fd-resp',
    });
    const response = await download(shop, responsabile, row.id);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ code: 'ACCESS_DENIED', message: expect.any(String) });
    expect(await shopAudit(owner(), shop.id, ['access_denied'])).toEqual([
      expect.objectContaining({ object_type: 'permission', object_id: 'invoices.view' }),
    ]);
  });

  it('BIL-016: una riga queued, error o rejected, una di un altro negozio, un id che non esiste e uno che non è un uuid → 404', async () => {
    const shop = await newShop('fd-404');
    const other = await newShop('fd-404-alt');
    const titolare = await newMember(shop, 'fd-404-tit', 'owner');
    const ids = [
      ...(
        await Promise.all(
          (['queued', 'error', 'rejected'] as const).map((status, index) =>
            insertSdiInvoice(owner(), {
              shopId: shop.id,
              stripeInvoiceId: `in_fd_404_${index}`,
              status,
              providerId: status === 'queued' ? null : `fake-fd-404-${index}`,
            }),
          ),
        )
      ).map((row) => row.id),
      (
        await insertSdiInvoice(owner(), {
          shopId: other.id,
          stripeInvoiceId: 'in_fd_404_altro',
          status: 'accepted',
          providerId: 'fake-fd-404-altro',
        })
      ).id,
      '019b2c3d-4e5f-7a8b-9c0d-1e2f3a4b5c6d',
      'non-un-uuid',
    ];
    for (const id of ids) expect((await download(shop, titolare, id)).status, id).toBe(404);
  });

  it('BIL-016: un documento che il fornitore non ha più → 404 DOCUMENT_NOT_AVAILABLE; un altro errore del fornitore → 502 PROVIDER_ERROR (decisione 15)', async () => {
    const shop = await newShop('fd-forn');
    const titolare = await newMember(shop, 'fd-fo-tit', 'owner');
    const missing = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: 'in_fd_mancante',
      status: 'accepted',
      providerId: 'fake-missing-fd',
    });
    const failing = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: 'in_fd_errore',
      status: 'sent',
      providerId: 'fake-error-fd',
    });
    const notAvailable = await download(shop, titolare, missing.id);
    expect(notAvailable.status).toBe(404);
    expect(await notAvailable.json()).toEqual({ code: 'DOCUMENT_NOT_AVAILABLE', message: expect.any(String) });
    const providerError = await download(shop, titolare, failing.id);
    expect(providerError.status).toBe(502);
    expect(await providerError.json()).toEqual({ code: 'PROVIDER_ERROR', message: expect.any(String) });
  });

  it('BIL-016: una riga con files_saved_at restituisce il PDF salvato nell’archivio, senza chiedere al fornitore; una nota di credito si chiama nota-di-credito-<numero>-<data>.pdf (R4)', async () => {
    const shop = await newShop('fd-arch');
    const titolare = await newMember(shop, 'fd-ar-tit', 'owner');
    const row = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: 'in_fd_archivio',
      kind: 'credit_note',
      refundId: 're_fd_archivio',
      status: 'accepted',
      // Un fornitore che fallirebbe: la risposta può venire solo dall'archivio.
      providerId: 'fake-error-fd-archivio',
      filesSavedAt: new Date(),
    });
    const key = expectedInvoiceKey(row, 'pdf');
    writtenKeys.push(key);
    await writeObject(key, `%PDF-1.4 copia salvata ${row.id}`, 'application/pdf');
    const response = await download(shop, titolare, row.id);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(response.headers.get('content-disposition')).toBe(
      `attachment; filename="nota-di-credito-${row.documentNumber}-${row.documentDate}.pdf"`,
    );
    expect(Buffer.from(await response.arrayBuffer()).toString('latin1')).toBe(`%PDF-1.4 copia salvata ${row.id}`);
  });

  it('BIL-016: con files_saved_at ma senza il file nell’archivio chiede al fornitore; se nemmeno lui l’ha → 404 DOCUMENT_NOT_AVAILABLE (R4)', async () => {
    const shop = await newShop('fd-noarch');
    const titolare = await newMember(shop, 'fd-na-tit', 'owner');
    const fromProvider = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: 'in_fd_ripiego',
      status: 'accepted',
      providerId: 'fake-fd-ripiego',
      filesSavedAt: new Date(),
    });
    const nowhere = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: 'in_fd_da_nessuna_parte',
      status: 'accepted',
      providerId: 'fake-missing-fd-nessuno',
      filesSavedAt: new Date(),
    });
    const fallback = await download(shop, titolare, fromProvider.id);
    expect(fallback.status).toBe(200);
    expect(Buffer.from(await fallback.arrayBuffer()).toString('latin1')).toContain('fake-fd-ripiego');
    const missing = await download(shop, titolare, nowhere.id);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ code: 'DOCUMENT_NOT_AVAILABLE', message: expect.any(String) });
  });

  it('BIL-016: un errore dell’archivio → 502 STORAGE_ERROR, senza dettagli dell’archivio (R4)', async () => {
    const shop = await newShop('fd-guasto');
    const titolare = await newMember(shop, 'fd-gu-tit', 'owner');
    const row = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: 'in_fd_guasto',
      status: 'accepted',
      providerId: 'fake-fd-guasto',
      filesSavedAt: new Date(),
    });
    storageFailure.next = true;
    const response = await download(shop, titolare, row.id);
    expect(response.status).toBe(502);
    const body = (await response.json()) as { code: string; message: string };
    expect(body).toEqual({ code: 'STORAGE_ERROR', message: expect.any(String) });
    expect(body.message).not.toContain('SlowDown');
  });
});
