import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ShopDetailView } from '@/app/x-admin/(pannello)/negozi/[id]/shop-detail-view';
import { plans } from '@/config/plans';
import { MODULES } from '@/modules/registry';
import { adminNotice } from '@/server/admin/notices';
import { sdiErrorLabel } from '@/server/admin/sdi-errors';
import {
  attributes,
  euroText,
  fakeAction,
  formsFor,
  formsOf,
  links,
  openTags,
  roleTexts,
  rowWith,
  selectOptions,
  SHOP_ID,
  type ShopSummaryData,
  summaryOf,
  textOf,
} from '../../../../fixtures/admin-views';

// La vista del dettaglio di un negozio, src/app/x-admin/(pannello)/negozi/[id]/shop-detail-view.tsx (07 ADM-004,
// ADM-005, ADM-006, ADM-012; ADM-T03, note (5), (11), (12) del piano e (g) della fase test, 17/12/2026), disegnata con
// dati simulati. Componente senza dati propri, con le proprietà:
// - summary: il risultato non nullo di shopSummary (src/server/db/admin-panel.ts, nota (a));
// - stripeCustomerUrl: il link al cliente su Stripe già calcolato dalla pagina con stripeCustomerUrl() di
//   src/server/admin/links.ts, oppure null (negozio senza cliente Stripe);
// - notice: il messaggio dell'esito (adminNotice del parametro esito) oppure null;
// - actions: le azioni server { grantModule, revokeModule, changePlan, closeShop, reopenShop, resendInvite }, ciascuna
//   `(formData: FormData) => Promise<void>`.
// Contratto della fase test:
// - <h1> con il nome del negozio; sottodominio, stato in italiano (come nell'elenco), dati fiscali (ragione sociale,
//   P.IVA, codice SDI) e «completi»/«incompleti», data di creazione e ultimo accesso gg/mm/aaaa a Roma;
// - pagamenti: il link al cliente su Stripe solo se stripeCustomerUrl non è null; il nome del piano (src/config/plans.ts);
//   ultimo pagamento e ultimo fallimento gg/mm/aaaa; «Giorni di tolleranza rimasti: <n>» se graceDaysLeft non è null;
//   «Contestazioni aperte: <n>»;
// - ogni modulo con un'azione manda il campo nascosto shopId con l'id del negozio;
// - moduli: una riga di tabella per riga di summary.modules, con il nome del modulo dal registro; «Togli» (modulo con
//   l'azione revokeModule e i campi nascosti shopId e module) solo sulle righe attive di origine trial o gift;
// - «Dai in prova» (grantModule, nascosti shopId e source = trial, un select module) e «Regala» (grantModule, nascosti
//   shopId e source = gift, un select module e un campo data endsOn facoltativo); i due select elencano tutti i moduli
//   vendibili del registro (non fiscale); niente moduli per dare o regalare se il negozio è closed;
// - cambio di piano (changePlan, nascosto shopId, select plan con i piani di src/config/plans.ts tranne quello attuale,
//   escluso o disabilitato) solo se il negozio ha un abbonamento (stripeSubscriptionId non nullo);
// - chiusura (closeShop, nascosto shopId, area di testo reason obbligatoria con minlength 10 e maxlength 500) solo se il
//   negozio non è closed; riapertura (reopenShop, nascosto shopId) solo se è closed e reopenUntil non è null, con la data
//   «fino al» gg/mm/aaaa;
// - «Reinvia l'invito» (resendInvite, nascosto shopId) solo se activeOwners è 0 e hasOwnerInvite è vero;
// - le fatture del negozio: una riga per riga di summary.invoices con numero e data del documento (gg/mm/aaaa da
//   AAAA-MM-GG), importo in euro it-IT, stato in italiano (queued «In coda», sent «Inviata», accepted «Consegnata»,
//   rejected «Scartata», error «Errore») e, se c'è, l'errore come lo scrive sdiErrorLabel; sola lettura;
// - il messaggio dell'esito in un elemento role="status" (kind ok) o role="alert" (kind error), nessuno senza.

const ACTIONS = {
  grantModule: fakeAction('grantModule'),
  revokeModule: fakeAction('revokeModule'),
  changePlan: fakeAction('changePlan'),
  closeShop: fakeAction('closeShop'),
  reopenShop: fakeAction('reopenShop'),
  resendInvite: fakeAction('resendInvite'),
};

const STRIPE_URL = 'https://dashboard.stripe.com/test/customers/cus_Prova123';

// Le date dei moduli non coincidono con quelle controllate altrove (creazione 01/04/2026, ultimo accesso 17/12/2026,
// ultimo pagamento 10/11/2026, ultimo fallimento 10/12/2026), così ogni controllo di una data legge il campo giusto.
const MODULE_ROWS: ShopSummaryData['modules'] = [
  {
    id: '0193f000-0000-7000-8000-0000000001a1',
    code: 'cassa',
    source: 'plan',
    startsAt: new Date('2026-04-02T08:00:00Z'),
    endsAt: null,
    active: true,
  },
  {
    id: '0193f000-0000-7000-8000-0000000001a2',
    code: 'whatsapp',
    source: 'trial',
    startsAt: new Date('2026-12-11T08:00:00Z'),
    endsAt: new Date('2026-12-25T08:00:00Z'),
    active: true,
  },
  {
    id: '0193f000-0000-7000-8000-0000000001a3',
    code: 'sito',
    source: 'gift',
    startsAt: new Date('2026-11-01T08:00:00Z'),
    endsAt: null,
    active: true,
  },
  {
    id: '0193f000-0000-7000-8000-0000000001a4',
    code: 'report',
    source: 'trial',
    startsAt: new Date('2026-06-01T08:00:00Z'),
    endsAt: new Date('2026-06-15T08:00:00Z'),
    active: false,
  },
  {
    id: '0193f000-0000-7000-8000-0000000001a5',
    code: 'vetrina',
    source: 'gift',
    startsAt: new Date('2026-05-01T08:00:00Z'),
    endsAt: new Date('2026-05-31T22:00:00Z'),
    active: false,
  },
  {
    id: '0193f000-0000-7000-8000-0000000001a6',
    code: 'magazzino',
    source: 'purchase',
    startsAt: new Date('2026-09-01T08:00:00Z'),
    endsAt: null,
    active: true,
  },
];

const INVOICE_ROWS: ShopSummaryData['invoices'] = [
  {
    id: '0193f000-0000-7000-8000-0000000002b1',
    kind: 'invoice',
    stripeInvoiceId: 'in_Prova101',
    refundId: null,
    documentNumber: 'PRV-0101',
    documentDate: '2026-12-01',
    amountCents: 12200,
    status: 'accepted',
    error: null,
    issuedAt: new Date('2026-12-01T10:00:00Z'),
    createdAt: new Date('2026-12-01T09:59:00Z'),
  },
  {
    id: '0193f000-0000-7000-8000-0000000002b2',
    kind: 'credit_note',
    stripeInvoiceId: 'in_Prova101',
    refundId: 're_Prova102',
    documentNumber: 'PRV-0102',
    documentDate: '2026-12-05',
    amountCents: 4900,
    status: 'error',
    error: 'http_502',
    issuedAt: null,
    createdAt: new Date('2026-12-05T09:00:00Z'),
  },
];

const SELLABLE = MODULES.filter((module) => module.sellable).map((module) => module.code);
const moduleName = (code: string) => MODULES.find((module) => module.code === code)!.name;

function render(
  summary: ShopSummaryData,
  extra: { stripeCustomerUrl?: string | null; notice?: ReturnType<typeof adminNotice> } = {},
): string {
  return renderToStaticMarkup(
    createElement(ShopDetailView, {
      summary,
      stripeCustomerUrl: extra.stripeCustomerUrl === undefined ? STRIPE_URL : extra.stripeCustomerUrl,
      notice: extra.notice ?? null,
      actions: ACTIONS,
    }),
  );
}

/** Il dettaglio d'esempio: negozio payment_failed con abbonamento, moduli e fatture. */
const BASE = summaryOf({ modules: MODULE_ROWS, invoices: INVOICE_ROWS });

/** Lo stesso negozio closed, riapribile fino al 16/01/2027 (reopenUntil è un istante, scritto come giorno di Roma). */
const CLOSED = summaryOf({
  shop: {
    status: 'closed',
    closedAt: new Date('2026-12-16T10:00:00Z'),
    reopenUntil: new Date('2027-01-16T10:00:00Z'),
  },
  billing: { stripeStatus: 'canceled', graceDaysLeft: null, graceStartedAt: null },
  modules: MODULE_ROWS,
});

describe('ShopDetailView (src/app/x-admin/(pannello)/negozi/[id]/shop-detail-view.tsx)', () => {
  it('ADM-004 ADM-006: mostra nome, sottodominio, stato, dati fiscali completi, data di creazione e ultimo accesso (gg/mm/aaaa a Roma)', () => {
    const html = render(BASE);
    expect(html).toMatch(/<h1[^>]*>[^<]*Ferramenta Rossi[^<]*<\/h1>/);
    const text = textOf(html);
    expect(text).toContain('ferramenta-rossi');
    expect(text.toLowerCase()).toContain('pagamento non riuscito');
    expect(text).toContain('Ferramenta Rossi S.r.l.');
    expect(text).toContain('01234567890');
    expect(text).toContain('ABC1234');
    expect(text).toMatch(/\bcompleti\b/);
    expect(text).toContain('01/04/2026');
    expect(text).toContain('17/12/2026');
    expect(text).not.toMatch(/\b(undefined|NaN)\b/);
  });

  it('ADM-004: dati fiscali incompleti si dicono «incompleti»', () => {
    const html = render(summaryOf({ shop: { fiscalComplete: false, sdiCode: null } }));
    expect(textOf(html)).toMatch(/\bincompleti\b/);
  });

  it('ADM-006: mostra il link al cliente su Stripe, il piano, ultimo pagamento e ultimo fallimento, i giorni di tolleranza rimasti e le contestazioni aperte', () => {
    const html = render(BASE);
    expect(links(html).map((link) => link.href)).toContain(STRIPE_URL);
    const text = textOf(html);
    expect(text).toContain(plans.find((plan) => plan.code === 'bottega')!.name);
    expect(text).toContain('10/11/2026');
    expect(text).toContain('10/12/2026');
    expect(text).toMatch(/Giorni di tolleranza rimasti:? 3\b/);
    expect(text).toMatch(/Contestazioni aperte:? 2\b/);
  });

  it('ADM-006: senza cliente Stripe non c’è il link a Stripe; senza contestazioni ne mostra zero', () => {
    const html = render(
      summaryOf({ billing: { stripeCustomerId: null, stripeSubscriptionId: null, openDisputes: 0 } }),
      { stripeCustomerUrl: null },
    );
    expect(html).not.toContain('dashboard.stripe.com');
    expect(textOf(html)).toMatch(/Contestazioni aperte:? 0\b/);
  });

  it('ADM-010: ogni modulo con un’azione manda l’id del negozio nel campo nascosto shopId', () => {
    for (const summary of [BASE, CLOSED]) {
      const forms = formsOf(render(summary)).filter((form) => form.action !== null);
      expect(forms.length).toBeGreaterThan(0);
      for (const form of forms) expect(form.hidden.shopId, form.action ?? '').toBe(SHOP_ID);
    }
  });

  it('ADM-005: una riga per modulo, con il nome dal registro; «Togli» solo sulle righe attive di prova e di omaggio, con shopId e il codice del modulo', () => {
    const html = render(BASE);
    for (const row of MODULE_ROWS) expect(() => rowWith(html, moduleName(row.code)), row.code).not.toThrow();
    const revoke = formsFor(html, 'revokeModule');
    expect(revoke.map((form) => form.hidden).sort((a, b) => a.module!.localeCompare(b.module!))).toEqual([
      { shopId: SHOP_ID, module: 'sito' },
      { shopId: SHOP_ID, module: 'whatsapp' },
    ]);
    for (const form of revoke) expect(form.text).toContain('Togli');
    expect(formsFor(rowWith(html, moduleName('whatsapp')), 'revokeModule')).toHaveLength(1);
    expect(formsFor(rowWith(html, moduleName('sito')), 'revokeModule')).toHaveLength(1);
    for (const code of ['cassa', 'report', 'vetrina', 'magazzino']) {
      expect(formsOf(rowWith(html, moduleName(code))), code).toEqual([]);
    }
  });

  it('ADM-005 MOD-007: «Dai in prova» e «Regala» elencano tutti i moduli vendibili del registro (non fiscale); la prova manda source trial, l’omaggio source gift con il giorno di fine facoltativo endsOn', () => {
    const html = render(BASE);
    const grants = formsFor(html, 'grantModule');
    expect(grants).toHaveLength(2);
    const trial = grants.find((form) => form.hidden.source === 'trial');
    const gift = grants.find((form) => form.hidden.source === 'gift');
    expect(trial?.hidden).toEqual({ shopId: SHOP_ID, source: 'trial' });
    expect(gift?.hidden).toEqual({ shopId: SHOP_ID, source: 'gift' });
    expect(trial!.text).toContain('Dai in prova');
    expect(gift!.text).toContain('Regala');
    for (const form of [trial!, gift!]) {
      const values = selectOptions(form.html, 'module')
        .map((option) => option.value)
        .filter((value) => value !== '');
      expect(values.sort()).toEqual([...SELLABLE].sort());
      expect(values).not.toContain('fiscale');
    }
    expect(trial!.fields).not.toContain('endsOn');
    const endsOn = openTags(gift!.html, 'input')
      .map(attributes)
      .find((attrs) => attrs.name === 'endsOn');
    expect(endsOn?.type).toBe('date');
    expect(endsOn).not.toHaveProperty('required');
  });

  it('ADM-005: a un negozio closed non si danno né si regalano moduli', () => {
    expect(formsFor(render(CLOSED), 'grantModule')).toEqual([]);
  });

  it('ADM-005 BIL-003: il cambio di piano elenca i piani del listino tranne quello attuale, con shopId', () => {
    const html = render(BASE);
    const forms = formsFor(html, 'changePlan');
    expect(forms).toHaveLength(1);
    expect(forms[0]!.hidden).toEqual({ shopId: SHOP_ID });
    const selectable = selectOptions(forms[0]!.html, 'plan')
      .filter((option) => !option.disabled && option.value !== '')
      .map((option) => option.value);
    expect(selectable.sort()).toEqual(
      plans
        .map((plan) => plan.code)
        .filter((code) => code !== 'bottega')
        .sort(),
    );
  });

  it('ADM-005: senza abbonamento non c’è il cambio di piano', () => {
    const html = render(summaryOf({ billing: { stripeSubscriptionId: null, stripeStatus: null, planCode: null } }));
    expect(formsFor(html, 'changePlan')).toEqual([]);
  });

  it('ADM-012: un negozio non closed ha la chiusura con il motivo (area di testo reason, da 10 a 500 caratteri, obbligatoria) e non la riapertura', () => {
    const html = render(BASE);
    const close = formsFor(html, 'closeShop');
    expect(close).toHaveLength(1);
    expect(close[0]!.hidden).toEqual({ shopId: SHOP_ID });
    const reason = openTags(close[0]!.html, 'textarea').map(attributes);
    expect(reason).toHaveLength(1);
    expect(reason[0]).toMatchObject({ name: 'reason', minlength: '10', maxlength: '500' });
    expect(reason[0]).toHaveProperty('required');
    expect(formsFor(html, 'reopenShop')).toEqual([]);
  });

  it('ADM-012: un negozio closed riapribile ha la riapertura, con la data fino a cui si può riaprire (gg/mm/aaaa), e non la chiusura', () => {
    const html = render(CLOSED);
    const reopen = formsFor(html, 'reopenShop');
    expect(reopen).toHaveLength(1);
    expect(reopen[0]!.hidden).toEqual({ shopId: SHOP_ID });
    expect(textOf(html)).toContain('16/01/2027');
    expect(formsFor(html, 'closeShop')).toEqual([]);
    expect(textOf(html).toLowerCase()).toContain('chiuso');
  });

  it('ADM-012: un negozio closed non più riapribile (reopenUntil null) non ha né la riapertura né la chiusura', () => {
    const html = render(summaryOf({ shop: { status: 'closed', closedAt: new Date('2026-10-01T10:00:00Z') } }));
    expect(formsFor(html, 'reopenShop')).toEqual([]);
    expect(formsFor(html, 'closeShop')).toEqual([]);
  });

  it.each([
    [0, true, 1],
    [0, false, 0],
    [1, true, 0],
    [2, false, 0],
  ])(
    'ADM-003 ADM-010: con %i titolari attivi e invito del titolare %s, «Reinvia l’invito» compare %i volte',
    (activeOwners, hasOwnerInvite, expected) => {
      const html = render(summaryOf({ shop: { activeOwners, hasOwnerInvite } }));
      const forms = formsFor(html, 'resendInvite');
      expect(forms).toHaveLength(expected);
      for (const form of forms) {
        expect(form.hidden).toEqual({ shopId: SHOP_ID });
        expect(form.text).toContain("Reinvia l'invito");
      }
    },
  );

  it('ADM-014 BIL-016: le fatture del negozio mostrano numero, data del documento (gg/mm/aaaa), importo in euro, stato e l’errore spiegato, in sola lettura', () => {
    const html = render(BASE);
    const accepted = textOf(rowWith(html, 'PRV-0101'));
    expect(accepted).toContain('01/12/2026');
    expect(accepted).toContain(euroText(12200));
    expect(accepted.toLowerCase()).toContain('consegnata');
    const failed = textOf(rowWith(html, 'PRV-0102'));
    expect(failed).toContain('05/12/2026');
    expect(failed).toContain(euroText(4900));
    expect(failed.toLowerCase()).toContain('errore');
    expect(failed).toContain(textOf(sdiErrorLabel('http_502')!));
    expect(formsOf(rowWith(html, 'PRV-0101'))).toEqual([]);
    expect(formsOf(rowWith(html, 'PRV-0102'))).toEqual([]);
  });

  it('ADM-005 ADM-012: il messaggio di un esito riuscito sta in role="status", quello di un errore in role="alert"; senza esito nessuno dei due', () => {
    const ok = adminNotice('chiuso')!;
    const okHtml = render(BASE, { notice: ok });
    expect(roleTexts(okHtml, 'status')).toEqual([textOf(ok.text)]);
    expect(roleTexts(okHtml, 'alert')).toEqual([]);

    const error = adminNotice('prova-usata')!;
    const errorHtml = render(BASE, { notice: error });
    expect(roleTexts(errorHtml, 'alert')).toEqual([textOf(error.text)]);
    expect(roleTexts(errorHtml, 'status')).toEqual([]);

    const none = render(BASE);
    expect(roleTexts(none, 'status')).toEqual([]);
    expect(roleTexts(none, 'alert')).toEqual([]);
  });
});
