// Aiuti dei test unitari delle pagine del pannello (07 ADM-004, ADM-005, ADM-006, ADM-012, ADM-014; ADM-T03, nota (g)
// della fase test): azioni server finte riconoscibili nell'HTML, lettura dell'HTML disegnato con renderToStaticMarkup
// (moduli, campi nascosti, opzioni, righe di tabella, collegamenti, messaggi) e righe d'esempio con i tipi delle
// letture di src/server/db/admin-panel.ts (nota (a)), ricavati dalle funzioni: nessun nome di tipo è fissato qui.
//
// Le viste ricevono le azioni server come proprietà, `(formData: FormData) => Promise<void>`. Un'azione finta di
// fakeAction(nome) porta la proprietà $$FORM_ACTION, la stessa che React usa per le azioni server vere (il modulo si
// può inviare anche prima che la pagina sia attiva): renderToStaticMarkup scrive allora il modulo con
// action="/azione/<nome>" (o, su un pulsante, formAction="/azione/<nome>"), così il test sa a quale azione manda ogni
// modulo. Il campo nascosto $ACTION_ID_<nome> che React aggiunge non conta fra i campi nascosti del modulo.
import type { listArchivedInvoices, listSdiInvoices, listShops, shopSummary } from '@/server/db/admin-panel';

export type ShopListRow = Awaited<ReturnType<typeof listShops>>[number];
export type ShopSummaryData = NonNullable<Awaited<ReturnType<typeof shopSummary>>>;
export type SdiListRow = Awaited<ReturnType<typeof listSdiInvoices>>[number];
export type ArchivedInvoiceRow = Awaited<ReturnType<typeof listArchivedInvoices>>[number];

/** Un'azione server del pannello, come la ricevono le viste. */
export type PanelAction = (formData: FormData) => Promise<void>;

const ACTION_PREFIX = '/azione/';

/** Un'azione server finta, che l'HTML disegnato mostra come action="/azione/<nome>". */
export function fakeAction(name: string): PanelAction {
  const action: PanelAction = async () => undefined;
  return Object.assign(action, {
    $$FORM_ACTION: () => ({
      name: `$ACTION_ID_${name}`,
      action: `${ACTION_PREFIX}${name}`,
      encType: 'multipart/form-data',
      method: 'POST',
      target: null,
      data: null,
    }),
  });
}

/** Il testo con i caratteri sostituiti da React rimessi com'erano. */
export function decode(value: string): string {
  return value
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

/** Il testo di un pezzo di HTML: senza marcatori, con gli spazi (anche quelli non divisibili) ridotti a uno. */
export function textOf(fragment: string): string {
  return decode(fragment.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.:;)])/g, '$1')
    .replace(/\(\s+/g, '(')
    .trim();
}

/** Gli attributi del marcatore di apertura dato, con i nomi in minuscolo (minLength → minlength). */
export function attributes(tag: string): Record<string, string> {
  const result: Record<string, string> = {};
  const body = tag.replace(/^<[a-zA-Z0-9-]+/, '').replace(/\/?>$/, '');
  for (const match of body.matchAll(/([^\s=]+)(?:="([^"]*)")?/g)) {
    result[match[1]!.toLowerCase()] = decode(match[2] ?? '');
  }
  return result;
}

/** I marcatori di apertura di un elemento nel pezzo di HTML (per esempio tutti gli <input …>). */
export function openTags(fragment: string, element: string): string[] {
  return [...fragment.matchAll(new RegExp(`<${element}\\b[^>]*>`, 'g'))].map((match) => match[0]);
}

function actionName(url: string | undefined): string | null {
  return url !== undefined && url.startsWith(ACTION_PREFIX) ? url.slice(ACTION_PREFIX.length) : null;
}

/** Un modulo (<form>) dell'HTML disegnato. */
export interface RenderedForm {
  /** Il nome dell'azione finta a cui manda (fakeAction), oppure null: un modulo senza azione server (GET). */
  action: string | null;
  html: string;
  text: string;
  /** I campi nascosti (nome → valore), senza quello che React aggiunge per l'azione. */
  hidden: Record<string, string>;
  /** I nomi dei campi visibili: input non nascosti, select e textarea. */
  fields: string[];
  /** I valori dei campi input visibili (nome → valore), come li disegna defaultValue. */
  values: Record<string, string>;
}

/** I moduli dell'HTML disegnato, nell'ordine. */
export function formsOf(html: string): RenderedForm[] {
  return [...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g)].map(([formHtml]) => {
    const open = /^<form\b[^>]*>/.exec(formHtml)![0];
    let action = actionName(attributes(open).action);
    for (const button of openTags(formHtml, 'button')) action ??= actionName(attributes(button).formaction);
    const hidden: Record<string, string> = {};
    const values: Record<string, string> = {};
    const fields: string[] = [];
    for (const input of openTags(formHtml, 'input')) {
      const attrs = attributes(input);
      const name = attrs.name;
      if (name === undefined || name.startsWith('$ACTION_')) continue;
      if (attrs.type === 'hidden') {
        hidden[name] = attrs.value ?? '';
      } else {
        fields.push(name);
        values[name] = attrs.value ?? '';
      }
    }
    for (const element of ['select', 'textarea']) {
      for (const tag of openTags(formHtml, element)) {
        const name = attributes(tag).name;
        if (name !== undefined) fields.push(name);
      }
    }
    return { action, html: formHtml, text: textOf(formHtml), hidden, fields, values };
  });
}

/** I moduli che mandano all'azione finta con il nome dato. */
export function formsFor(html: string, action: string): RenderedForm[] {
  return formsOf(html).filter((form) => form.action === action);
}

/** Un'opzione di un <select>. */
export interface RenderedOption {
  value: string;
  text: string;
  disabled: boolean;
  selected: boolean;
}

/** Le opzioni del <select> con il nome dato nel pezzo di HTML (un solo select con quel nome). */
export function selectOptions(fragment: string, name: string): RenderedOption[] {
  const selects = [...fragment.matchAll(/<select\b[^>]*>[\s\S]*?<\/select>/g)]
    .map(([select]) => select)
    .filter((select) => attributes(/^<select\b[^>]*>/.exec(select)![0]).name === name);
  if (selects.length !== 1) throw new Error(`Attesi un solo <select name="${name}">, trovati ${selects.length}.`);
  return [...selects[0]!.matchAll(/(<option\b[^>]*>)([\s\S]*?)<\/option>/g)].map((match) => {
    const attrs = attributes(match[1]!);
    return {
      value: attrs.value ?? textOf(match[2]!),
      text: textOf(match[2]!),
      disabled: 'disabled' in attrs,
      selected: 'selected' in attrs,
    };
  });
}

/** Le righe di tabella (<tr>) del pezzo di HTML. */
export function tableRows(fragment: string): string[] {
  return [...fragment.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/g)].map((match) => match[0]);
}

/**
 * L'unica riga di tabella di dati il cui testo contiene quello dato. Una riga con un <select> (un modulo per scegliere,
 * non una riga di dati) non conta: le sue opzioni nominano per esempio tutti i moduli.
 */
export function rowWith(html: string, needle: string): string {
  const rows = tableRows(html).filter((row) => !/<select\b/.test(row) && textOf(row).includes(needle));
  if (rows.length !== 1) throw new Error(`Attesa una sola riga con «${needle}», trovate ${rows.length}.`);
  return rows[0]!;
}

/** I collegamenti (<a href>) del pezzo di HTML, con l'indirizzo e il testo. */
export function links(fragment: string): { href: string; text: string }[] {
  return [...fragment.matchAll(/(<a\b[^>]*>)([\s\S]*?)<\/a>/g)]
    .map((match) => ({ href: attributes(match[1]!).href, text: textOf(match[2]!) }))
    .filter((link): link is { href: string; text: string } => link.href !== undefined);
}

/** I parametri dei collegamenti al percorso dato del pannello (per esempio /negozi?q=…&pagina=…). */
export function linkParams(fragment: string, path: string): URLSearchParams[] {
  return links(fragment)
    .map(({ href }) => new URL(href, 'https://admin.esempio.test'))
    .filter((url) => url.pathname === path)
    .map((url) => url.searchParams);
}

/** Il testo degli elementi con il ruolo dato (role="status" o role="alert"). */
export function roleTexts(html: string, role: 'status' | 'alert'): string[] {
  return [...html.matchAll(/<([a-z0-9]+)\b[^>]*\brole="([^"]*)"[^>]*>([\s\S]*?)<\/\1>/g)]
    .filter((match) => match[2] === role)
    .map((match) => textOf(match[3]!));
}

const EURO = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' });

/** Un importo in centesimi in euro it-IT, come lo legge textOf (gli spazi non divisibili diventano spazi). */
export function euroText(cents: number): string {
  return EURO.format(cents / 100).replace(/\s+/g, ' ');
}

// --- Righe d'esempio ---

export const ADMIN_ID = '0193f000-0000-7000-8000-00000000ad01';
export const SHOP_ID = '0193f000-0000-7000-8000-0000000000b1';

/** Una riga dell'elenco dei negozi (listShops). */
export function shopRow(overrides: Partial<ShopListRow> = {}): ShopListRow {
  return {
    id: SHOP_ID,
    name: 'Ferramenta Rossi',
    subdomain: 'ferramenta-rossi',
    vatNumber: '01234567890',
    status: 'active',
    isTest: false,
    planCode: 'professionale',
    activeModules: ['cassa', 'whatsapp'],
    // 23:30 UTC del 16/12 è il 17/12 a Roma (ora solare, UTC+1).
    lastActivityAt: new Date('2026-12-16T23:30:00Z'),
    // 22:30 UTC del 31/03 è l'01/04 a Roma (ora legale, UTC+2).
    createdAt: new Date('2026-03-31T22:30:00Z'),
    closedAt: null,
    fiscalComplete: true,
    ...overrides,
  };
}

/** Il dettaglio di un negozio (shopSummary), con le parti da cambiare. */
export function summaryOf(
  overrides: {
    shop?: Partial<ShopSummaryData['shop']>;
    billing?: Partial<ShopSummaryData['billing']>;
    modules?: ShopSummaryData['modules'];
    invoices?: ShopSummaryData['invoices'];
  } = {},
): ShopSummaryData {
  return {
    shop: {
      id: SHOP_ID,
      name: 'Ferramenta Rossi',
      subdomain: 'ferramenta-rossi',
      status: 'payment_failed',
      isTest: false,
      createdAt: new Date('2026-03-31T22:30:00Z'),
      lastActivityAt: new Date('2026-12-16T23:30:00Z'),
      closedAt: null,
      reopenedAt: null,
      reopenUntil: null,
      purgeRequestedAt: null,
      legalName: 'Ferramenta Rossi S.r.l.',
      vatNumber: '01234567890',
      taxCode: null,
      sdiCode: 'ABC1234',
      pec: null,
      address: { street: 'Via Roma 1', city: 'Roma', zip: '00100', province: 'RM', country: 'IT' as const },
      fiscalComplete: true,
      activeOwners: 1,
      hasOwnerInvite: false,
      ...overrides.shop,
    },
    billing: {
      stripeCustomerId: 'cus_Prova123',
      stripeSubscriptionId: 'sub_Prova123',
      stripeStatus: 'past_due',
      planCode: 'bottega',
      currentPeriodEnd: new Date('2027-01-10T23:00:00Z'),
      cancelAtPeriodEnd: false,
      lastPaidAt: new Date('2026-11-10T09:00:00Z'),
      lastPaymentFailedAt: new Date('2026-12-10T09:00:00Z'),
      graceStartedAt: new Date('2026-12-10T09:00:00Z'),
      graceDaysLeft: 3,
      suspendedAt: null,
      openDisputes: 2,
      ...overrides.billing,
    },
    modules: overrides.modules ?? [],
    invoices: overrides.invoices ?? [],
  };
}

/** Una riga dell'elenco delle fatture elettroniche (listSdiInvoices). */
export function sdiRow(overrides: Partial<SdiListRow> = {}): SdiListRow {
  return {
    id: '0193f000-0000-7000-8000-0000000000c1',
    shopId: SHOP_ID,
    shopName: 'Ferramenta Rossi',
    shopSubdomain: 'ferramenta-rossi',
    stripeInvoiceId: 'in_Prova001',
    kind: 'invoice',
    refundId: null,
    amountCents: 12200,
    status: 'sent',
    error: null,
    documentNumber: 'PRV-0001',
    documentDate: '2026-12-01',
    issuedAt: new Date('2026-12-01T10:00:00Z'),
    createdAt: new Date('2026-12-01T09:59:00Z'),
    reissued: false,
    ...overrides,
  };
}

/** Una riga dell'archivio delle fatture dei negozi cancellati (listArchivedInvoices). */
export function archivedRow(overrides: Partial<ArchivedInvoiceRow> = {}): ArchivedInvoiceRow {
  return {
    id: '0193f000-0000-7000-8000-0000000000d1',
    sourceShopId: '0193f000-0000-7000-8000-0000000000e1',
    shopLegalName: 'Merceria Bianchi di Anna Bianchi',
    shopVatNumber: '09876543210',
    shopTaxCode: null,
    stripeInvoiceId: 'in_Archivio001',
    kind: 'invoice',
    refundId: null,
    providerId: 'prov-0001',
    status: 'accepted',
    amountCents: 4900,
    bolloCents: 0,
    documentNumber: 'ARC-0001',
    documentDate: '2026-02-03',
    issuedAt: new Date('2026-02-03T10:00:00Z'),
    archivedAt: new Date('2026-10-01T02:00:00Z'),
    ...overrides,
  };
}
