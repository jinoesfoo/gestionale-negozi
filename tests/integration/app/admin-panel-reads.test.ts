import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { listArchivedInvoices, listSdiInvoices, listShops, shopSummary } from '@/server/db/admin-panel';
import { closeDb } from '@/server/db/client';
import { DbError } from '@/server/db/errors';
import { changePlatformAdmin, nominateAdmin } from '../../fixtures/admin';
import { insertTestInvitation, setShopLifecycle, shopLifecycleOf, sqlStateOf } from '../../fixtures/admin-panel';
import { createTestUser, deleteTestUsers, type TestUser } from '../../fixtures/auth';
import { closeRolePools, rolePool } from '../../fixtures/db';
import { insertSdiInvoice, type SdiRow, type SdiStatus } from '../../fixtures/sdi-invoices';
import {
  COMPLETE_FISCAL_DATA,
  insertSubscriptionRow,
  NO_FISCAL_DATA,
  setFiscalData,
  type TestFiscalData,
} from '../../fixtures/shop-billing';
import { grantTestModule } from '../../fixtures/shop-modules';
import {
  addShopMember,
  addShopOwner,
  createTestShop,
  deleteTestShops,
  setMembership,
  type TestShop,
} from '../../fixtures/shops';

// Le letture del pannello amministratore (07 ADM-004, ADM-006, ADM-014 e §Letture e scritture; 02, righe 155-158;
// note del piano di ADM-T03 (2) e (4) e della fase test (a), 17/12/2026), sul database vero: src/server/db/admin-panel.ts
// con listShops, shopSummary, listSdiInvoices e listArchivedInvoices, ognuna dentro withUser(adminId), e le funzioni di
// piattaforma chiamate direttamente da app_user per i casi di permesso. Il contratto provato qui:
// - listShops(adminId, { search?, limit?, offset? }) → righe { id, name, subdomain, vatNumber, status, isTest, planCode,
//   activeModules, lastActivityAt, createdAt, closedAt, fiscalComplete }: ricerca senza distinzione di maiuscole su nome,
//   sottodominio e P.IVA (anche parziale), con «%» e «_» presi alla lettera; planCode dalla riga di subscriptions;
//   activeModules con la regola di MOD-002 (righe iniziate e non finite, di qualunque origine), nessuno per un negozio
//   closed; lastActivityAt = GREATEST(created_at, last_activity_at, reopened_at); fiscalComplete con la regola di
//   BIL-017 (ragione sociale, indirizzo con via, città, CAP e provincia, P.IVA o codice fiscale, codice SDI o PEC; un
//   campo di soli spazi vale vuoto); limit fra 1 e 200 (fuori dall'intervallo si porta al limite più vicino), offset
//   non negativo (un valore negativo vale 0);
// - shopSummary(adminId, shopId) → null per un negozio sconosciuto, altrimenti { shop, billing, modules, invoices } con
//   i campi della nota (a); graceDaysLeft solo per un negozio payment_failed, dai 7 giorni di graceDays di
//   platform_config: con la tolleranza iniziata esattamente 2 giorni prima valgono 5 (la regola del banner del titolare,
//   giorni di calendario di Roma fino alla data di sospensione), a tolleranza scaduta 0, mai sotto zero; reopenUntil =
//   closed_at + closedRetentionDays (30) per un negozio closed riapribile, null oltre la conservazione, con
//   purge_requested_at o per un negozio non closed; activeOwners conta i titolari attivi, hasOwnerInvite dice se il
//   negozio ha un invito con ruolo owner (anche scaduto: è quello da reinviare); invoices sono le ultime 50 righe di
//   sdi_invoices del negozio, con numero e data (AAAA-MM-GG) del documento; openDisputes (ADM-006) conta i dispute_id
//   distinti degli eventi charge.dispute.* elaborati del cliente del negozio (created, e updated per una contestazione
//   nata da una richiesta) senza un charge.dispute.closed con lo stesso dispute_id; una chiusura `lost` (senza paid_at)
//   non cambia lo stato del negozio;
// - listSdiInvoices(adminId, { status?, limit?, offset? }) → righe { id, shopId, shopName, shopSubdomain,
//   stripeInvoiceId, kind, refundId, amountCents, status, error, documentNumber, documentDate, issuedAt, createdAt,
//   reissued } per stato (senza stato: tutti), con reissued vero per una riga rejected il cui documento ha una riga non
//   rejected; uno stato fuori dai cinque → DbError 22023;
// - listArchivedInvoices(adminId, { search?, limit?, offset? }) → le colonne di admin_list_archived_invoices in camelCase;
// - chi non è amministratore (anche con la nomina revocata) riceve un DbError 42501 da ogni lettura; le funzioni
//   admin_list_shops, admin_shop_summary e admin_list_sdi_invoices chiamate senza app.user_id o con un contesto di
//   negozio (app.shop_id impostato) danno 42501 anche a un amministratore.
// Il database è condiviso con gli altri file, che girano in parallelo: i nomi dei negozi portano l'etichetta casuale di
// questo file (con lettere, così non somiglia a una P.IVA) e le letture che guardano tutti i negozi si controllano solo
// sulle righe di questo file. Le date si spostano retrodatando le colonne con il proprietario (00 §5), mai oltre 40
// giorni (shops_close_inactive_trials, chiamata dai test del worker, guarda i negozi in prova inattivi da 53 giorni).
// I negozi con righe di sdi_invoices si cancellano con purge_shop (deleteTestShops), gli eventi Stripe per id, il
// negozio cancellato per l'archivio lascia la sua riga in issued_invoices_archive (R-DATI-9), come in
// sdi-invoices.test.ts. In fase test il modulo src/server/db/admin-panel.ts non esiste: il file fallisce al caricamento.

const owner = () => rolePool('owner');
const app = () => rolePool('app');
const worker = () => rolePool('worker');
const RUN = randomBytes(4).toString('hex');
/** L'etichetta dei nomi dei negozi di questo file: comincia con lettere, così non è mai una parte di una P.IVA. */
const TAG = `adm${RUN}`;
const EVENT_PREFIX = `evt_admt03_${RUN}_`;
const DAY_SECONDS = 86_400;
const DAY_MS = DAY_SECONDS * 1000;
const HOUR_MS = 3_600_000;
const shops: TestShop[] = [];
const users: TestUser[] = [];
let eventCounter = 0;
let shopCounter = 0;

afterAll(async () => {
  await owner().query('DELETE FROM public.stripe_events WHERE id LIKE $1', [`${EVENT_PREFIX}%`]);
  // La riga di piattaforma shop_purged del negozio cancellato per l'archivio.
  await owner().query(
    "DELETE FROM public.audit_log WHERE shop_id IS NULL AND action = 'shop_purged' AND object_id = ANY($1::text[])",
    [shops.map((shop) => shop.id)],
  );
  await deleteTestShops(
    owner(),
    shops.map((shop) => shop.id),
  );
  await deleteTestUsers(
    owner(),
    users.map((user) => user.id),
  );
  await closeDb();
  await closeRolePools();
});

async function newUser(label: string): Promise<TestUser> {
  const user = await createTestUser(owner(), label);
  users.push(user);
  return user;
}

async function newAdmin(label: string): Promise<TestUser> {
  const user = await newUser(label);
  await nominateAdmin(owner(), user.id);
  return user;
}

/** Un negozio di prova con il nome dato (che di norma contiene TAG). */
async function newShop(name: string, status: 'trial' | 'closed' = 'trial'): Promise<TestShop> {
  shopCounter += 1;
  const shop = await createTestShop(owner(), `adm3r-${shopCounter}`, { name, status });
  shops.push(shop);
  return shop;
}

/** Una P.IVA casuale di 11 cifre. */
const randomVat = () => String(randomInt(10_000_000_000, 99_999_999_999));

/** Gli id delle righe, nell'ordine. */
const idsOf = (rows: readonly { id: string }[]) => rows.map((row) => row.id);

/** Gli id delle righe che appartengono ai negozi dati, nell'ordine. */
const onlyShops = (rows: readonly { id: string }[], wanted: readonly TestShop[]) =>
  idsOf(rows).filter((id) => wanted.some((shop) => shop.id === id));

/** Il codice SQLSTATE dell'errore di una promessa (o «riuscita»), controllando che sia un DbError. */
async function dbErrorCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return 'riuscita';
  } catch (error) {
    expect(error, 'gli errori del database risalgono come DbError').toBeInstanceOf(DbError);
    return (error as DbError).code;
  }
}

/** Una riga di shop_modules con origine plan, come la scrive la sincronizzazione (voce di Stripe obbligatoria). */
async function insertPlanModule(shopId: string, moduleCode: string, endedSecondsAgo: number | null = null) {
  await owner().query(
    `INSERT INTO public.shop_modules (shop_id, module_code, source, stripe_subscription_item_id, starts_at, ends_at,
                                      created_by)
     VALUES ($1::uuid, $2, 'plan', $3, now() - interval '1 day',
             CASE WHEN $4::double precision IS NULL THEN NULL
                  ELSE now() - make_interval(secs => $4::double precision) END,
             'system:stripe')`,
    [shopId, moduleCode, `si_${TAG}_${moduleCode}_${randomBytes(3).toString('hex')}`, endedSecondsAgo],
  );
}

/** Un evento Stripe elaborato (processed_at impostato), scritto dal proprietario come lo lascia il worker. */
async function insertProcessedEvent(type: string, customerId: string, disputeId: string | null): Promise<void> {
  eventCounter += 1;
  await owner().query(
    `INSERT INTO public.stripe_events (id, type, customer_id, dispute_id, processed_at)
     VALUES ($1, $2, $3, $4, now())`,
    [`${EVENT_PREFIX}${eventCounter}`, type, customerId, disputeId],
  );
}

/** Tutte le righe di listSdiInvoices per lo stato dato (o per tutti), pagina per pagina da 200. */
async function allSdiInvoices(adminId: string, status?: SdiStatus) {
  const found: Awaited<ReturnType<typeof listSdiInvoices>> = [];
  for (let page = 0; page < 100; page += 1) {
    const rows = await listSdiInvoices(adminId, {
      ...(status === undefined ? {} : { status }),
      limit: 200,
      offset: page * 200,
    });
    found.push(...rows);
    if (rows.length < 200) return found;
  }
  throw new Error('Troppe righe di sdi_invoices nel database dei test.');
}

describe('listShops (ADM-004)', () => {
  it('ADM-004: tre negozi: ricerca per P.IVA anche parziale, per nome senza distinzione di maiuscole e per sottodominio; ogni riga ha stato, piano, date e fiscalComplete vero solo per il negozio con tutti i dati di BIL-017', async () => {
    const admin = await newAdmin('elenco');
    const vat = randomVat();
    const alfa = await newShop(`Elenco ${TAG} Ferramenta Alfa`);
    const beta = await newShop(`Elenco ${TAG} Merceria Beta`);
    const gamma = await newShop(`Elenco ${TAG} Cartoleria Gamma`);
    const mine = [alfa, beta, gamma];
    await setFiscalData(owner(), alfa.id, { ...COMPLETE_FISCAL_DATA, vat_number: vat });
    // Tutti i dati tranne la ragione sociale, fatta di soli spazi: non è completo.
    await setFiscalData(owner(), gamma.id, { ...COMPLETE_FISCAL_DATA, legal_name: '   ', vat_number: randomVat() });
    await insertSubscriptionRow(owner(), beta.id, {
      customerId: `cus_${TAG}_beta`,
      subscriptionId: `sub_${TAG}_beta`,
      stripeStatus: 'active',
      planCode: 'professionale',
    });

    expect(
      onlyShops(await listShops(admin.id, { search: vat.slice(2, 10), limit: 200 }), mine),
      'P.IVA parziale',
    ).toEqual([alfa.id]);
    expect(onlyShops(await listShops(admin.id, { search: vat, limit: 200 }), mine), 'P.IVA intera').toEqual([alfa.id]);
    expect(idsOf(await listShops(admin.id, { search: `eLENCO ${TAG.toUpperCase()} fERRAMENTA aLFA` })), 'nome').toEqual(
      [alfa.id],
    );
    expect(idsOf(await listShops(admin.id, { search: gamma.subdomain.toUpperCase() })), 'sottodominio').toEqual([
      gamma.id,
    ]);
    expect(idsOf(await listShops(admin.id, { search: `Elenco ${TAG} Inesistente` })), 'nessun risultato').toEqual([]);

    const rows = await listShops(admin.id, { search: `Elenco ${TAG}` });
    expect(idsOf(rows).sort()).toEqual(mine.map((shop) => shop.id).sort());
    const byId = new Map(rows.map((row) => [row.id, row]));
    for (const shop of mine) {
      const lifecycle = await shopLifecycleOf(owner(), shop.id);
      expect(byId.get(shop.id), shop.name).toEqual({
        id: shop.id,
        name: shop.name,
        subdomain: shop.subdomain,
        vatNumber: shop === alfa ? vat : shop === beta ? null : expect.stringMatching(/^[0-9]{11}$/),
        status: 'trial',
        isTest: false,
        planCode: shop === beta ? 'professionale' : null,
        activeModules: [],
        lastActivityAt: lifecycle.created_at,
        createdAt: lifecycle.created_at,
        closedAt: null,
        fiscalComplete: shop === alfa,
      });
    }
  });

  it('ADM-004: nella ricerca «%» e «_» valgono alla lettera, non come caratteri jolly', async () => {
    const admin = await newAdmin('jolly');
    const percent = await newShop(`Sconti 50% ${TAG}`);
    const notPercent = await newShop(`Sconti 50x ${TAG}`);
    const underscore = await newShop(`Bazar_${TAG}`);
    const notUnderscore = await newShop(`BazarZ${TAG}`);
    const mine = [percent, notPercent, underscore, notUnderscore];

    expect(idsOf(await listShops(admin.id, { search: `50% ${TAG}` }))).toEqual([percent.id]);
    expect(idsOf(await listShops(admin.id, { search: `bazar_${TAG}` }))).toEqual([underscore.id]);
    expect(onlyShops(await listShops(admin.id, { search: '%', limit: 200 }), mine)).toEqual([percent.id]);
    expect(onlyShops(await listShops(admin.id, { search: '_', limit: 200 }), mine)).toEqual([underscore.id]);
  });

  it('ADM-004 BIL-017: fiscalComplete segue la regola di BIL-017: P.IVA o codice fiscale, codice SDI o PEC, indirizzo con via, città, CAP e provincia; un campo di soli spazi vale vuoto', async () => {
    const admin = await newAdmin('fiscali');
    const address = COMPLETE_FISCAL_DATA.address!;
    const cases: readonly (readonly [label: string, data: TestFiscalData, complete: boolean])[] = [
      ['P.IVA e codice SDI', COMPLETE_FISCAL_DATA, true],
      [
        'codice fiscale e PEC',
        {
          ...COMPLETE_FISCAL_DATA,
          vat_number: null,
          tax_code: 'RSSMRA80A01H501U',
          sdi_code: null,
          pec: 'bottega.prova@pec.example.it',
        },
        true,
      ],
      ['ragione sociale di soli spazi', { ...COMPLETE_FISCAL_DATA, legal_name: '   ' }, false],
      ['città di soli spazi', { ...COMPLETE_FISCAL_DATA, address: { ...address, city: '  ' } }, false],
      [
        'indirizzo senza provincia',
        {
          ...COMPLETE_FISCAL_DATA,
          address: { street: address.street, city: address.city, zip: address.zip, country: address.country },
        },
        false,
      ],
      ['senza codice SDI né PEC', { ...COMPLETE_FISCAL_DATA, sdi_code: null, pec: null }, false],
      ['senza P.IVA né codice fiscale', { ...COMPLETE_FISCAL_DATA, vat_number: null, tax_code: null }, false],
      ['senza indirizzo', { ...COMPLETE_FISCAL_DATA, address: null }, false],
      ['nessun dato', NO_FISCAL_DATA, false],
    ];
    const created: { label: string; shop: TestShop; complete: boolean }[] = [];
    for (const [label, data, complete] of cases) {
      const shop = await newShop(`Fiscale ${TAG} ${created.length}`);
      await setFiscalData(owner(), shop.id, data);
      created.push({ label, shop, complete });
    }
    const rows = await listShops(admin.id, { search: `Fiscale ${TAG}` });
    const byId = new Map(rows.map((row) => [row.id, row.fiscalComplete]));
    for (const { label, shop, complete } of created) expect(byId.get(shop.id), label).toBe(complete);
  });

  it('ADM-004 ADM-013: lastActivityAt è GREATEST(created_at, last_activity_at, reopened_at)', async () => {
    const admin = await newAdmin('attivita');
    const created = await newShop(`Attivita ${TAG} creato`);
    await setShopLifecycle(owner(), created.id, { last_activity_at: 5 * DAY_SECONDS });
    const touched = await newShop(`Attivita ${TAG} toccato`);
    await setShopLifecycle(owner(), touched.id, { created_at: 10 * DAY_SECONDS, last_activity_at: 3 * DAY_SECONDS });
    const reopened = await newShop(`Attivita ${TAG} riaperto`);
    await setShopLifecycle(owner(), reopened.id, {
      created_at: 10 * DAY_SECONDS,
      last_activity_at: 8 * DAY_SECONDS,
      reopened_at: DAY_SECONDS,
    });

    const rows = new Map((await listShops(admin.id, { search: `Attivita ${TAG}` })).map((row) => [row.id, row]));
    expect(rows.get(created.id)?.lastActivityAt, 'creazione').toEqual(
      (await shopLifecycleOf(owner(), created.id)).created_at,
    );
    expect(rows.get(touched.id)?.lastActivityAt, 'ultimo accesso').toEqual(
      (await shopLifecycleOf(owner(), touched.id)).last_activity_at,
    );
    expect(rows.get(reopened.id)?.lastActivityAt, 'riapertura').toEqual(
      (await shopLifecycleOf(owner(), reopened.id)).reopened_at,
    );
    expect(rows.get(touched.id)?.createdAt, 'la data di creazione resta quella retrodatata').toEqual(
      (await shopLifecycleOf(owner(), touched.id)).created_at,
    );
  });

  it('ADM-004 MOD-002 MOD-006: activeModules sono i moduli con una riga iniziata e non finita, di qualunque origine; un negozio closed non ne ha', async () => {
    const admin = await newAdmin('moduli');
    const open = await newShop(`Moduli ${TAG} aperto`);
    await grantTestModule(owner(), open.id, 'whatsapp', { source: 'gift' });
    await grantTestModule(owner(), open.id, 'sito', { source: 'gift', startedSecondsAgo: 7200, endsInSeconds: -3600 });
    await grantTestModule(owner(), open.id, 'report', { source: 'gift', startedSecondsAgo: -3600 });
    await grantTestModule(owner(), open.id, 'vetrina', { source: 'trial', endsInSeconds: 10 * DAY_SECONDS });
    await insertPlanModule(open.id, 'cassa');
    await insertPlanModule(open.id, 'sospesi', 60);
    const closed = await newShop(`Moduli ${TAG} chiuso`, 'closed');
    await grantTestModule(owner(), closed.id, 'whatsapp', { source: 'gift' });
    await insertPlanModule(closed.id, 'cassa');

    const rows = new Map((await listShops(admin.id, { search: `Moduli ${TAG}` })).map((row) => [row.id, row]));
    expect([...(rows.get(open.id)?.activeModules ?? [])].sort()).toEqual(['cassa', 'vetrina', 'whatsapp']);
    expect(rows.get(closed.id)).toMatchObject({ status: 'closed', activeModules: [], closedAt: expect.any(Date) });
  });

  it('ADM-004: limit e offset scorrono le righe senza ripetizioni; limit fuori da 1–200 si porta al limite più vicino, offset negativo vale 0', async () => {
    const admin = await newAdmin('pagine');
    const mine = [
      await newShop(`Pagine ${TAG} uno`),
      await newShop(`Pagine ${TAG} due`),
      await newShop(`Pagine ${TAG} tre`),
    ];
    const search = `Pagine ${TAG}`;
    const all = await listShops(admin.id, { search });
    expect(idsOf(all).sort()).toEqual(mine.map((shop) => shop.id).sort());

    const pages = [];
    for (const offset of [0, 1, 2]) pages.push(await listShops(admin.id, { search, limit: 1, offset }));
    expect(pages.map((page) => page.length)).toEqual([1, 1, 1]);
    expect(pages.flatMap(idsOf), 'le pagine seguono l’ordine dell’elenco intero').toEqual(idsOf(all));
    expect(await listShops(admin.id, { search, limit: 1, offset: 3 })).toEqual([]);
    expect(await listShops(admin.id, { search, limit: 0 }), 'limit 0 vale 1').toHaveLength(1);
    expect(await listShops(admin.id, { search, limit: -5 }), 'limit negativo vale 1').toHaveLength(1);
    expect(await listShops(admin.id, { search, limit: 500 }), 'limit 500 vale 200').toHaveLength(3);
    expect(idsOf(await listShops(admin.id, { search, offset: -5 })), 'offset negativo vale 0').toEqual(idsOf(all));
  });
});

describe('shopSummary (ADM-004, ADM-006)', () => {
  it('ADM-004 ADM-006: per un negozio sconosciuto restituisce null', async () => {
    const admin = await newAdmin('dett-ignoto');
    expect(await shopSummary(admin.id, randomUUID())).toBeNull();
  });

  it('ADM-004 ADM-006: il dettaglio ha i dati del negozio con la completezza fiscale e i conteggi dei titolari, i pagamenti, tutti i moduli con active e le fatture con numero e data del documento', async () => {
    const admin = await newAdmin('dettaglio');
    const shop = await newShop(`Dettaglio ${TAG}`);
    const vat = randomVat();
    const fiscal: TestFiscalData = { ...COMPLETE_FISCAL_DATA, vat_number: vat };
    await setFiscalData(owner(), shop.id, fiscal);
    await setShopLifecycle(owner(), shop.id, { status: 'active' });
    await addShopOwner(owner(), shop.id, (await newUser('dett-tit')).id);
    const former = await addShopOwner(owner(), shop.id, (await newUser('dett-ex')).id);
    await setMembership(owner(), former, { active: false });
    await addShopMember(owner(), shop.id, (await newUser('dett-man')).id, 'manager');
    const customer = `cus_${TAG}_dett`;
    await insertSubscriptionRow(owner(), shop.id, {
      customerId: customer,
      subscriptionId: `sub_${TAG}_dett`,
      stripeStatus: 'active',
      planCode: 'bottega',
    });
    await owner().query(
      `UPDATE public.subscriptions
          SET current_period_end = now() + interval '20 days', last_paid_at = now() - interval '10 days'
        WHERE shop_id = $1::uuid`,
      [shop.id],
    );
    const dates = await owner().query<{ current_period_end: Date; last_paid_at: Date }>(
      'SELECT current_period_end, last_paid_at FROM public.subscriptions WHERE shop_id = $1::uuid',
      [shop.id],
    );
    const gift = await grantTestModule(owner(), shop.id, 'whatsapp', { source: 'gift' });
    const ended = await grantTestModule(owner(), shop.id, 'sito', {
      source: 'gift',
      startedSecondsAgo: 2 * DAY_SECONDS,
      endsInSeconds: -DAY_SECONDS,
    });
    const invoice = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: `in_${TAG}_dett`,
      status: 'accepted',
      providerId: `fake-${TAG}-dett`,
    });
    const creditNote = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: `in_${TAG}_dett`,
      kind: 'credit_note',
      refundId: `re_${TAG}_dett`,
      status: 'error',
      error: 'http_502',
      amountCents: 1500,
    });
    const lifecycle = await shopLifecycleOf(owner(), shop.id);

    const summary = await shopSummary(admin.id, shop.id);
    expect(summary).not.toBeNull();
    expect(summary!.shop).toEqual({
      id: shop.id,
      name: shop.name,
      subdomain: shop.subdomain,
      status: 'active',
      isTest: false,
      createdAt: lifecycle.created_at,
      lastActivityAt: lifecycle.created_at,
      closedAt: null,
      reopenedAt: null,
      reopenUntil: null,
      purgeRequestedAt: null,
      legalName: fiscal.legal_name,
      vatNumber: vat,
      taxCode: null,
      sdiCode: fiscal.sdi_code,
      pec: null,
      address: fiscal.address,
      fiscalComplete: true,
      activeOwners: 1,
      hasOwnerInvite: false,
    });
    expect(summary!.billing).toEqual({
      stripeCustomerId: customer,
      stripeSubscriptionId: `sub_${TAG}_dett`,
      stripeStatus: 'active',
      planCode: 'bottega',
      currentPeriodEnd: dates.rows[0]!.current_period_end,
      cancelAtPeriodEnd: false,
      lastPaidAt: dates.rows[0]!.last_paid_at,
      lastPaymentFailedAt: null,
      graceStartedAt: null,
      graceDaysLeft: null,
      suspendedAt: null,
      openDisputes: 0,
    });
    const byCode = (a: { code: string }, b: { code: string }) => (a.code < b.code ? -1 : 1);
    expect([...summary!.modules].sort(byCode)).toEqual([
      { id: ended, code: 'sito', source: 'gift', startsAt: expect.any(Date), endsAt: expect.any(Date), active: false },
      { id: gift, code: 'whatsapp', source: 'gift', startsAt: expect.any(Date), endsAt: null, active: true },
    ]);
    const invoiceView = (row: SdiRow) => ({
      id: row.id,
      kind: row.kind,
      stripeInvoiceId: row.stripeInvoiceId,
      refundId: row.refundId,
      documentNumber: row.documentNumber,
      documentDate: row.documentDate,
      amountCents: row.amountCents,
      status: row.status,
      error: row.error,
      issuedAt: row.issuedAt,
      createdAt: row.createdAt,
    });
    const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1);
    expect([...summary!.invoices].sort(byId)).toEqual([invoiceView(invoice), invoiceView(creditNote)].sort(byId));
  });

  it('ADM-004: invoices sono le ultime 50 righe di sdi_invoices del negozio', async () => {
    const admin = await newAdmin('dett-50');
    const shop = await newShop(`Cinquanta ${TAG}`);
    const rows: SdiRow[] = [];
    for (let minutes = 1; minutes <= 51; minutes += 1) {
      rows.push(
        await insertSdiInvoice(owner(), {
          shopId: shop.id,
          stripeInvoiceId: `in_${TAG}_50_${minutes}`,
          createdMinutesAgo: minutes,
        }),
      );
    }
    const summary = await shopSummary(admin.id, shop.id);
    expect(summary!.invoices).toHaveLength(50);
    expect(idsOf(summary!.invoices), 'la più vecchia (51 minuti fa) non c’è').not.toContain(rows[50]!.id);
    expect(idsOf(summary!.invoices).sort()).toEqual(idsOf(rows.slice(0, 50)).sort());
  });

  it('ADM-006: graceDaysLeft vale solo per un negozio payment_failed: 5 con la tolleranza iniziata 2 giorni fa, 0 a tolleranza scaduta, null negli altri stati', async () => {
    const admin = await newAdmin('tolleranza');
    const failing = await newShop(`Tolleranza ${TAG} in corso`);
    await setShopLifecycle(owner(), failing.id, { status: 'payment_failed', grace_started_at: 2 * DAY_SECONDS });
    const expired = await newShop(`Tolleranza ${TAG} scaduta`);
    await setShopLifecycle(owner(), expired.id, { status: 'payment_failed', grace_started_at: 8 * DAY_SECONDS });
    const active = await newShop(`Tolleranza ${TAG} attivo`);
    await setShopLifecycle(owner(), active.id, { status: 'active', grace_started_at: 2 * DAY_SECONDS });
    const trial = await newShop(`Tolleranza ${TAG} prova`);

    const failingSummary = await shopSummary(admin.id, failing.id);
    expect(failingSummary!.billing).toMatchObject({
      graceStartedAt: (await shopLifecycleOf(owner(), failing.id)).grace_started_at,
      graceDaysLeft: 5,
    });
    expect((await shopSummary(admin.id, expired.id))!.billing.graceDaysLeft, 'tolleranza scaduta').toBe(0);
    expect((await shopSummary(admin.id, active.id))!.billing.graceDaysLeft, 'negozio active').toBeNull();
    expect((await shopSummary(admin.id, trial.id))!.billing.graceDaysLeft, 'negozio in prova').toBeNull();
  });

  it('ADM-012: reopenUntil è closed_at + 30 giorni per un negozio closed riapribile; null oltre la conservazione, con purge_requested_at o per un negozio aperto', async () => {
    const admin = await newAdmin('riapribile');
    const recent = await newShop(`Riapribile ${TAG} recente`, 'closed');
    await setShopLifecycle(owner(), recent.id, { closed_at: 5 * DAY_SECONDS });
    const old = await newShop(`Riapribile ${TAG} vecchio`, 'closed');
    await setShopLifecycle(owner(), old.id, { closed_at: 31 * DAY_SECONDS });
    const purging = await newShop(`Riapribile ${TAG} cancellando`, 'closed');
    await setShopLifecycle(owner(), purging.id, { closed_at: 5 * DAY_SECONDS, purge_requested_at: DAY_SECONDS });
    const open = await newShop(`Riapribile ${TAG} aperto`);

    const recentSummary = (await shopSummary(admin.id, recent.id))!;
    const closedAt = (await shopLifecycleOf(owner(), recent.id)).closed_at!;
    expect(recentSummary.shop.closedAt).toEqual(closedAt);
    expect(recentSummary.shop.reopenUntil).toBeInstanceOf(Date);
    // Trenta giorni di calendario: un cambio dell'ora legale nel mezzo sposta l'istante di un'ora al più.
    expect(
      Math.abs(recentSummary.shop.reopenUntil!.getTime() - (closedAt.getTime() + 30 * DAY_MS)),
    ).toBeLessThanOrEqual(HOUR_MS);
    expect((await shopSummary(admin.id, old.id))!.shop.reopenUntil, 'oltre la conservazione').toBeNull();
    const purgingSummary = (await shopSummary(admin.id, purging.id))!;
    expect(purgingSummary.shop.reopenUntil, 'cancellazione richiesta').toBeNull();
    expect(purgingSummary.shop.purgeRequestedAt).toEqual(
      (await shopLifecycleOf(owner(), purging.id)).purge_requested_at,
    );
    expect((await shopSummary(admin.id, open.id))!.shop.reopenUntil, 'negozio aperto').toBeNull();
  });

  it('ADM-010: activeOwners e hasOwnerInvite: un invito owner (anche scaduto) senza titolari attivi dà 0 e true; un invito manager non conta', async () => {
    const admin = await newAdmin('inviti');
    const invited = await newShop(`Inviti ${TAG} titolare`);
    await insertTestInvitation(owner(), invited.id, {
      email: `titolare-${RUN}@prove.invalid`,
      role: 'owner',
      invitedBy: admin.id,
    });
    const expired = await newShop(`Inviti ${TAG} scaduto`);
    await insertTestInvitation(owner(), expired.id, {
      email: `scaduto-${RUN}@prove.invalid`,
      role: 'owner',
      invitedBy: admin.id,
      expiresInSeconds: -DAY_SECONDS,
    });
    const manager = await newShop(`Inviti ${TAG} gestore`);
    await insertTestInvitation(owner(), manager.id, {
      email: `gestore-${RUN}@prove.invalid`,
      role: 'manager',
      invitedBy: admin.id,
    });

    expect((await shopSummary(admin.id, invited.id))!.shop).toMatchObject({ activeOwners: 0, hasOwnerInvite: true });
    expect((await shopSummary(admin.id, expired.id))!.shop).toMatchObject({ activeOwners: 0, hasOwnerInvite: true });
    expect((await shopSummary(admin.id, manager.id))!.shop).toMatchObject({ activeOwners: 0, hasOwnerInvite: false });
  });

  // Che una chiusura lost non cambi da sola lo stato del negozio lo prova la sincronizzazione vera,
  // tests/integration/worker/billing-sync.test.ts («BIL-018: chiusa lost lascia il negozio in payment_failed…»): qui gli
  // eventi si scrivono a mano e nessuno potrebbe cambiare lo stato, quindi non lo si controlla (correzione della
  // revisione di ADM-T03, punto 4).
  it('ADM-006 BIL-018: openDisputes conta le contestazioni elaborate del cliente del negozio senza chiusura: created e updated con dispute_id contano una volta per dispute_id, quelle di un altro cliente e quelle senza dispute_id no; una chiusura con lo stesso dispute_id la toglie dal conto', async () => {
    const admin = await newAdmin('contestazioni');
    const shop = await newShop(`Contestazioni ${TAG}`);
    await setShopLifecycle(owner(), shop.id, { status: 'active' });
    const customer = `cus_${TAG}_disp`;
    const other = `cus_${TAG}_altro`;
    await insertSubscriptionRow(owner(), shop.id, {
      customerId: customer,
      subscriptionId: `sub_${TAG}_disp`,
      stripeStatus: 'active',
      planCode: 'bottega',
    });
    const disputes = async () => (await shopSummary(admin.id, shop.id))!.billing.openDisputes;
    const first = `dp_${TAG}_1`;
    const fromInquiry = `dp_${TAG}_2`;

    expect(await disputes(), 'nessun evento').toBe(0);
    await insertProcessedEvent('charge.dispute.created', customer, first);
    expect(await disputes(), 'dopo charge.dispute.created').toBe(1);
    await insertProcessedEvent('charge.dispute.created', other, `dp_${TAG}_altro`);
    expect(await disputes(), 'la contestazione di un altro cliente non conta').toBe(1);
    // Una richiesta (inquiry): l'evento resta senza dispute_id.
    await insertProcessedEvent('charge.dispute.created', customer, null);
    expect(await disputes(), 'un evento senza dispute_id non conta').toBe(1);
    await insertProcessedEvent('charge.dispute.updated', customer, fromInquiry);
    expect(await disputes(), 'contestazione nata da una richiesta (charge.dispute.updated)').toBe(2);
    await insertProcessedEvent('charge.dispute.updated', customer, first);
    expect(await disputes(), 'lo stesso dispute_id conta una volta').toBe(2);
    // Chiusura lost: niente paid_at sull'evento.
    await insertProcessedEvent('charge.dispute.closed', customer, first);
    expect(await disputes(), 'dopo charge.dispute.closed con lo stesso dispute_id').toBe(1);
    await insertProcessedEvent('charge.dispute.closed', customer, fromInquiry);
    expect(await disputes(), 'tutte chiuse').toBe(0);
  });
});

describe('listSdiInvoices (ADM-014)', () => {
  it('ADM-014: il filtro per stato restituisce solo le righe di quello stato, senza stato tutte; ogni riga ha numero e data del documento, nome e sottodominio del negozio e reissued vero solo per una riga rejected già riemessa', async () => {
    const admin = await newAdmin('fatture');
    const shop = await newShop(`Fatture ${TAG}`);
    const row = (status: SdiStatus, invoice: string, extra: Partial<Parameters<typeof insertSdiInvoice>[1]> = {}) =>
      insertSdiInvoice(owner(), {
        shopId: shop.id,
        stripeInvoiceId: `in_${TAG}_${invoice}`,
        status,
        ...(status === 'queued' || status === 'error' ? {} : { providerId: `fake-${TAG}-${invoice}-${status}` }),
        ...extra,
      });
    const queued = await row('queued', 'q');
    const sent = await row('sent', 's');
    const accepted = await row('accepted', 'a');
    const error = await row('error', 'e', { error: 'http_502' });
    const reissuedRejected = await row('rejected', 'r1', { error: 'error:00200' });
    const reissue = await row('queued', 'r1');
    const rejected = await row('rejected', 'r2', { error: 'error:00200' });
    const creditNote = await row('error', 'nc', { kind: 'credit_note', refundId: `re_${TAG}_nc`, amountCents: 900 });
    const mine = [queued, sent, accepted, error, reissuedRejected, reissue, rejected, creditNote];
    const expected: Record<SdiStatus, SdiRow[]> = {
      queued: [queued, reissue],
      sent: [sent],
      accepted: [accepted],
      rejected: [reissuedRejected, rejected],
      error: [error, creditNote],
    };
    const mineOf = (rows: readonly { id: string; shopId: string }[]) =>
      rows
        .filter((entry) => entry.shopId === shop.id)
        .map((entry) => entry.id)
        .sort();

    for (const status of Object.keys(expected) as SdiStatus[]) {
      const rows = await allSdiInvoices(admin.id, status);
      expect(
        rows.every((entry) => entry.status === status),
        `${status}: solo righe in quello stato`,
      ).toBe(true);
      expect(mineOf(rows), status).toEqual(idsOf(expected[status]).sort());
    }
    const all = await allSdiInvoices(admin.id);
    expect(mineOf(all), 'senza stato: tutte').toEqual(idsOf(mine).sort());

    const byId = new Map(all.map((entry) => [entry.id, entry]));
    const view = (entry: SdiRow, reissued: boolean) => ({
      id: entry.id,
      shopId: shop.id,
      shopName: shop.name,
      shopSubdomain: shop.subdomain,
      stripeInvoiceId: entry.stripeInvoiceId,
      kind: entry.kind,
      refundId: entry.refundId,
      amountCents: entry.amountCents,
      status: entry.status,
      error: entry.error,
      documentNumber: entry.documentNumber,
      documentDate: entry.documentDate,
      issuedAt: entry.issuedAt,
      createdAt: entry.createdAt,
      reissued,
    });
    expect(byId.get(reissuedRejected.id), 'rejected con una riga non rejected dello stesso documento').toEqual(
      view(reissuedRejected, true),
    );
    expect(byId.get(rejected.id), 'rejected senza riemissione').toEqual(view(rejected, false));
    expect(byId.get(creditNote.id), 'nota di credito').toEqual(view(creditNote, false));
    for (const entry of [queued, sent, accepted, error, reissue]) {
      expect(byId.get(entry.id), entry.status).toEqual(view(entry, false));
    }
  });

  it('ADM-014: uno stato fuori dai cinque dà un DbError 22023 (anche chiamando la funzione con app_user); NULL vale tutti gli stati', async () => {
    const admin = await newAdmin('fatt-stato');
    expect(await dbErrorCode(listSdiInvoices(admin.id, { status: 'smarrita' as never }))).toBe('22023');
    expect(
      await sqlStateOf(app(), { userId: admin.id }, "SELECT * FROM public.admin_list_sdi_invoices('smarrita', 10, 0)"),
    ).toBe('22023');
    expect(
      await sqlStateOf(app(), { userId: admin.id }, 'SELECT * FROM public.admin_list_sdi_invoices(NULL, NULL, NULL)'),
    ).toBeNull();
  });
});

describe('listArchivedInvoices (ADM-014, BIL-013)', () => {
  it('BIL-013 BIL-016 ADM-014: dopo purge_shop di un negozio con una fattura accepted, la ricerca per P.IVA trova la riga archiviata con le colonne in camelCase', async () => {
    const admin = await newAdmin('archivio');
    const vat = randomVat();
    const shop = await newShop(`Archivio ${TAG}`);
    await setFiscalData(owner(), shop.id, {
      ...COMPLETE_FISCAL_DATA,
      legal_name: `Negozio archiviato ${TAG}`,
      vat_number: vat,
    });
    const accepted = await insertSdiInvoice(owner(), {
      shopId: shop.id,
      stripeInvoiceId: `in_${TAG}_arch`,
      status: 'accepted',
      providerId: `fake-${TAG}-arch`,
    });
    await setShopLifecycle(owner(), shop.id, { status: 'closed', closed_at: 40 * DAY_SECONDS });
    await worker().query('SELECT public.purge_shop($1::uuid)', [shop.id]);

    const found = await listArchivedInvoices(admin.id, { search: vat });
    expect(found).toEqual([
      expect.objectContaining({
        id: accepted.id,
        sourceShopId: shop.id,
        shopLegalName: `Negozio archiviato ${TAG}`,
        shopVatNumber: vat,
        shopTaxCode: null,
        stripeInvoiceId: accepted.stripeInvoiceId,
        kind: 'invoice',
        refundId: null,
        providerId: `fake-${TAG}-arch`,
        status: 'accepted',
        amountCents: accepted.amountCents,
        bolloCents: accepted.bolloCents,
        documentNumber: accepted.documentNumber,
        issuedAt: accepted.issuedAt,
        archivedAt: expect.any(Date),
      }),
    ]);
  });
});

describe('permessi delle letture (NEG-006, ADM-004, ADM-006, ADM-014)', () => {
  it('NEG-006 ADM-004 ADM-006 ADM-014: chi non è amministratore, anche con la nomina revocata, riceve un DbError 42501 da ogni lettura del pannello', async () => {
    const plain = await newUser('non-admin');
    const revoked = await newAdmin('revocato');
    await changePlatformAdmin(owner(), revoked.id, { active: false });
    const shop = await newShop(`Permessi ${TAG}`);
    for (const user of [plain, revoked]) {
      expect(await dbErrorCode(listShops(user.id, { search: TAG })), 'listShops').toBe('42501');
      expect(await dbErrorCode(shopSummary(user.id, shop.id)), 'shopSummary').toBe('42501');
      expect(await dbErrorCode(listSdiInvoices(user.id, {})), 'listSdiInvoices').toBe('42501');
      expect(await dbErrorCode(listArchivedInvoices(user.id, {})), 'listArchivedInvoices').toBe('42501');
    }
  });

  it('NEG-006: admin_list_shops, admin_shop_summary e admin_list_sdi_invoices senza app.user_id (fuori da withUser) o con un contesto di negozio danno 42501 anche a un amministratore; admin_list_archived_invoices senza app.user_id dà 42501', async () => {
    const admin = await newAdmin('contesto');
    const shop = await newShop(`Contesto ${TAG}`);
    const reads: readonly (readonly [name: string, text: string, values: unknown[]])[] = [
      ['admin_list_shops', 'SELECT * FROM public.admin_list_shops(NULL, 10, 0)', []],
      ['admin_shop_summary', 'SELECT public.admin_shop_summary($1::uuid)', [shop.id]],
      ['admin_list_sdi_invoices', 'SELECT * FROM public.admin_list_sdi_invoices(NULL, 10, 0)', []],
    ];
    for (const [name, text, values] of reads) {
      expect(await sqlStateOf(app(), {}, text, values), `${name} senza utente`).toBe('42501');
      expect(
        await sqlStateOf(app(), { userId: admin.id, shopId: shop.id }, text, values),
        `${name} in un negozio`,
      ).toBe('42501');
      expect(await sqlStateOf(app(), { userId: admin.id }, text, values), `${name} dentro withUser`).toBeNull();
    }
    expect(
      await sqlStateOf(app(), {}, 'SELECT * FROM public.admin_list_archived_invoices(NULL, 10, 0)'),
      'admin_list_archived_invoices senza utente',
    ).toBe('42501');
  });
});
