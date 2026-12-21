// La vista del dettaglio di un negozio del pannello (07 ADM-004, ADM-005, ADM-006, ADM-012; ADM-T03, note (5), (11),
// (12) del piano e (g), (h) della fase test, 17/12/2026), senza dati propri: summary è il riepilogo di shopSummary,
// stripeCustomerUrl il link al cliente su Stripe già calcolato dalla pagina (null senza cliente), notice il messaggio
// dell'esito dell'ultima azione e actions le azioni server di actions.ts. Ogni modulo con un'azione manda l'id del
// negozio nel campo nascosto shopId; i pulsanti compaiono solo quando l'azione ha senso nello stato del negozio
// (moduli da dare solo a un negozio non chiuso, cambio di piano solo con un abbonamento, chiusura o riapertura secondo
// lo stato, reinvio dell'invito solo senza titolari attivi e con un invito del titolare). Le fatture sono in sola
// lettura: «Ritenta» e «Riemetti» stanno nella pagina Fatture.
import type { ReactNode } from 'react';
import { plans } from '@/config/plans';
import { platform } from '@/config/platform';
import { MODULES } from '@/modules/registry';
import { sdiErrorLabel } from '@/server/admin/sdi-errors';
import type { shopSummary } from '@/server/db/admin-panel';
import {
  formatDay,
  formatDocumentDay,
  formatEuro,
  kindLabel,
  moduleName,
  NoticeMessage,
  type PanelAction,
  type PanelNotice,
  planName,
  sdiStatusLabel,
  shopStatusLabel,
} from '../../panel-ui';

type ShopSummaryData = NonNullable<Awaited<ReturnType<typeof shopSummary>>>;
type ShopData = ShopSummaryData['shop'];
type BillingData = ShopSummaryData['billing'];
type ModuleRow = ShopSummaryData['modules'][number];
type InvoiceRow = ShopSummaryData['invoices'][number];

export interface ShopDetailActions {
  grantModule: PanelAction;
  revokeModule: PanelAction;
  changePlan: PanelAction;
  closeShop: PanelAction;
  reopenShop: PanelAction;
  resendInvite: PanelAction;
}

const NONE = '—';

/** I moduli che si danno in prova o si regalano: quelli vendibili del registro (non fiscale). */
const SELLABLE_MODULES = MODULES.filter((module) => module.sellable);

const SOURCE_LABELS: Readonly<Record<string, string>> = {
  plan: 'Piano',
  purchase: 'Acquisto',
  trial: 'Prova',
  gift: 'Omaggio',
};

/** Le origini delle righe che «Togli» chiude: prove e omaggi. */
const REVOCABLE_SOURCES = new Set(['trial', 'gift']);

function sourceLabel(source: string): string {
  return Object.hasOwn(SOURCE_LABELS, source) ? SOURCE_LABELS[source]! : source;
}

function formatAddress(address: ShopData['address']): string {
  if (address === null || address === undefined) return NONE;
  const place = [address.zip, address.city].filter((part) => part !== null && part !== '').join(' ');
  const province = address.province === null || address.province === '' ? '' : ` (${address.province})`;
  const text = [address.street, `${place}${province}`].filter((part) => part !== null && part !== '').join(', ');
  return text === '' ? NONE : text;
}

function ShopIdField({ shopId }: { shopId: string }) {
  return <input type="hidden" name="shopId" value={shopId} />;
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}

function ShopSection({ shop }: { shop: ShopData }) {
  return (
    <Section id="negozio" title="Negozio">
      <dl>
        <dt>Sottodominio</dt>
        <dd>{shop.subdomain}</dd>
        <dt>Stato</dt>
        <dd>
          {shopStatusLabel(shop.status)}
          {shop.isTest ? ' (negozio di prova)' : ''}
        </dd>
        <dt>Creato il</dt>
        <dd>{formatDay(shop.createdAt)}</dd>
        <dt>Ultimo accesso</dt>
        <dd>{formatDay(shop.lastActivityAt)}</dd>
        {shop.closedAt === null ? null : (
          <>
            <dt>Chiuso il</dt>
            <dd>{formatDay(shop.closedAt)}</dd>
          </>
        )}
        {shop.reopenedAt === null ? null : (
          <>
            <dt>Riaperto il</dt>
            <dd>{formatDay(shop.reopenedAt)}</dd>
          </>
        )}
        {shop.purgeRequestedAt === null ? null : (
          <>
            <dt>Cancellazione chiesta il</dt>
            <dd>{formatDay(shop.purgeRequestedAt)}</dd>
          </>
        )}
      </dl>
    </Section>
  );
}

function FiscalSection({ shop }: { shop: ShopData }) {
  return (
    <Section id="dati-fiscali" title="Dati fiscali">
      <p>Dati fiscali {shop.fiscalComplete ? 'completi' : 'incompleti'}</p>
      <dl>
        <dt>Ragione sociale</dt>
        <dd>{shop.legalName ?? NONE}</dd>
        <dt>P.IVA</dt>
        <dd>{shop.vatNumber ?? NONE}</dd>
        <dt>Codice fiscale</dt>
        <dd>{shop.taxCode ?? NONE}</dd>
        <dt>Codice SDI</dt>
        <dd>{shop.sdiCode ?? NONE}</dd>
        <dt>PEC</dt>
        <dd>{shop.pec ?? NONE}</dd>
        <dt>Indirizzo</dt>
        <dd>{formatAddress(shop.address)}</dd>
      </dl>
    </Section>
  );
}

/**
 * Gli stati finali di un abbonamento Stripe, come FINAL_SUBSCRIPTION_STATUSES di src/server/billing/checkout.ts: con uno
 * di questi non c'è una voce di piano da cambiare. Scritti qui perché la vista non importa i moduli di Stripe del server.
 */
const FINAL_SUBSCRIPTION_STATUSES: ReadonlySet<string> = new Set(['canceled', 'incomplete_expired']);

function BillingSection({
  shopId,
  shopClosed,
  billing,
  stripeCustomerUrl,
  changePlan,
}: {
  shopId: string;
  shopClosed: boolean;
  billing: BillingData;
  stripeCustomerUrl: string | null;
  changePlan: PanelAction;
}) {
  const otherPlans = plans.filter((plan) => plan.code !== billing.planCode);
  // Il cambio di piano (ADM-005) serve solo con un abbonamento non finale su un negozio aperto: negli altri casi il
  // server risponderebbe comunque «senza-abbonamento» (correzione della revisione, punto 3).
  const planChangeable =
    billing.stripeSubscriptionId !== null &&
    !FINAL_SUBSCRIPTION_STATUSES.has(billing.stripeStatus ?? '') &&
    !shopClosed;
  return (
    <Section id="pagamenti" title="Pagamenti">
      {stripeCustomerUrl === null ? (
        <p>Nessun cliente su Stripe.</p>
      ) : (
        <p>
          <a href={stripeCustomerUrl} target="_blank" rel="noreferrer">
            Apri il cliente su Stripe
          </a>
        </p>
      )}
      <dl>
        <dt>Piano</dt>
        <dd>{planName(billing.planCode)}</dd>
        <dt>Stato dell&apos;abbonamento su Stripe</dt>
        <dd>{billing.stripeStatus ?? NONE}</dd>
        <dt>Fine del periodo</dt>
        <dd>
          {formatDay(billing.currentPeriodEnd)}
          {billing.cancelAtPeriodEnd ? ' (disdetto a fine periodo)' : ''}
        </dd>
        <dt>Ultimo pagamento</dt>
        <dd>{formatDay(billing.lastPaidAt)}</dd>
        <dt>Ultimo pagamento non riuscito</dt>
        <dd>{formatDay(billing.lastPaymentFailedAt)}</dd>
        {billing.graceStartedAt === null ? null : (
          <>
            <dt>Tolleranza iniziata il</dt>
            <dd>{formatDay(billing.graceStartedAt)}</dd>
          </>
        )}
        {billing.suspendedAt === null ? null : (
          <>
            <dt>Sospeso il</dt>
            <dd>{formatDay(billing.suspendedAt)}</dd>
          </>
        )}
      </dl>
      {billing.graceDaysLeft === null ? null : <p>Giorni di tolleranza rimasti: {billing.graceDaysLeft}</p>}
      <p>Contestazioni aperte: {billing.openDisputes}</p>
      {!planChangeable ? null : (
        <form action={changePlan}>
          <ShopIdField shopId={shopId} />
          <label htmlFor="cambio-piano">Nuovo piano</label>{' '}
          <select id="cambio-piano" name="plan" required defaultValue="">
            <option value="" disabled>
              Scegli un piano
            </option>
            {otherPlans.map((plan) => (
              <option key={plan.code} value={plan.code}>
                {plan.name}
              </option>
            ))}
          </select>{' '}
          <button type="submit">Cambia piano</button>
        </form>
      )}
    </Section>
  );
}

function ModuleSelect({ id }: { id: string }) {
  return (
    <>
      <label htmlFor={id}>Modulo</label>{' '}
      <select id={id} name="module" required defaultValue="">
        <option value="" disabled>
          Scegli un modulo
        </option>
        {SELLABLE_MODULES.map((module) => (
          <option key={module.code} value={module.code}>
            {module.name}
          </option>
        ))}
      </select>
    </>
  );
}

function ModuleRowView({ shopId, row, revokeModule }: { shopId: string; row: ModuleRow; revokeModule: PanelAction }) {
  return (
    <tr>
      <td>{moduleName(row.code)}</td>
      <td>{sourceLabel(row.source)}</td>
      <td>{formatDay(row.startsAt)}</td>
      <td>{row.endsAt === null ? 'senza scadenza' : formatDay(row.endsAt)}</td>
      <td>{row.active ? 'attivo' : 'finito'}</td>
      <td>
        {row.active && REVOCABLE_SOURCES.has(row.source) ? (
          <form action={revokeModule}>
            <ShopIdField shopId={shopId} />
            <input type="hidden" name="module" value={row.code} />
            <button type="submit">Togli</button>
          </form>
        ) : null}
      </td>
    </tr>
  );
}

function ModulesSection({
  shop,
  modules,
  grantModule,
  revokeModule,
}: {
  shop: ShopData;
  modules: readonly ModuleRow[];
  grantModule: PanelAction;
  revokeModule: PanelAction;
}) {
  return (
    <Section id="moduli" title="Moduli">
      {modules.length === 0 ? (
        <p>Nessun modulo</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th scope="col">Modulo</th>
              <th scope="col">Origine</th>
              <th scope="col">Dal</th>
              <th scope="col">Al</th>
              <th scope="col">Stato</th>
              <th scope="col">Azioni</th>
            </tr>
          </thead>
          <tbody>
            {modules.map((row) => (
              <ModuleRowView key={row.id} shopId={shop.id} row={row} revokeModule={revokeModule} />
            ))}
          </tbody>
        </table>
      )}
      {shop.status === 'closed' ? null : (
        <>
          <form action={grantModule}>
            <ShopIdField shopId={shop.id} />
            <input type="hidden" name="source" value="trial" />
            <ModuleSelect id="prova-modulo" /> <button type="submit">Dai in prova</button> (per{' '}
            {platform.moduleTrialDays} giorni)
          </form>
          <form action={grantModule}>
            <ShopIdField shopId={shop.id} />
            <input type="hidden" name="source" value="gift" />
            <ModuleSelect id="omaggio-modulo" />{' '}
            <label htmlFor="omaggio-fine">Fino al (facoltativo, vuoto senza scadenza)</label>{' '}
            <input id="omaggio-fine" type="date" name="endsOn" /> <button type="submit">Regala</button>
          </form>
        </>
      )}
    </Section>
  );
}

function InvoicesSection({ invoices }: { invoices: readonly InvoiceRow[] }) {
  return (
    <Section id="fatture" title="Fatture">
      {invoices.length === 0 ? (
        <p>Nessuna fattura</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th scope="col">Numero</th>
              <th scope="col">Data</th>
              <th scope="col">Tipo</th>
              <th scope="col">Importo</th>
              <th scope="col">Stato</th>
              <th scope="col">Errore</th>
            </tr>
          </thead>
          <tbody>
            {invoices.map((invoice) => (
              <tr key={invoice.id}>
                <td>{invoice.documentNumber}</td>
                <td>{formatDocumentDay(invoice.documentDate)}</td>
                <td>{kindLabel(invoice.kind)}</td>
                <td>{formatEuro(invoice.amountCents)}</td>
                <td>{sdiStatusLabel(invoice.status)}</td>
                <td>{sdiErrorLabel(invoice.error) ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Section>
  );
}

function OwnerSection({ shop, resendInvite }: { shop: ShopData; resendInvite: PanelAction }) {
  return (
    <Section id="titolare" title="Titolare">
      {shop.activeOwners > 0 ? (
        <p>Titolari attivi: {shop.activeOwners}</p>
      ) : shop.hasOwnerInvite ? (
        <>
          <p>Il titolare non ha ancora accettato l&apos;invito.</p>
          <form action={resendInvite}>
            <ShopIdField shopId={shop.id} />
            <button type="submit">Reinvia l&apos;invito</button>
          </form>
        </>
      ) : (
        <p>Nessun titolare attivo e nessun invito del titolare.</p>
      )}
    </Section>
  );
}

function ClosingSection({
  shop,
  closeShop,
  reopenShop,
}: {
  shop: ShopData;
  closeShop: PanelAction;
  reopenShop: PanelAction;
}) {
  if (shop.status !== 'closed') {
    return (
      <Section id="chiusura" title="Chiusura">
        <form action={closeShop}>
          <ShopIdField shopId={shop.id} />
          <p>
            <label htmlFor="motivo-chiusura">Motivo della chiusura</label>
          </p>
          <textarea id="motivo-chiusura" name="reason" required minLength={10} maxLength={500} rows={3} />
          <p>
            Il motivo resta nel registro e non va nell&apos;email ai titolari. La chiusura annulla l&apos;abbonamento su
            Stripe.
          </p>
          <button type="submit">Chiudi il negozio</button>
        </form>
      </Section>
    );
  }
  return (
    <Section id="chiusura" title="Riapertura">
      {shop.reopenUntil === null ? (
        <p>Il negozio non si può più riaprire.</p>
      ) : (
        <form action={reopenShop}>
          <ShopIdField shopId={shop.id} />
          <p>Si può riaprire fino al {formatDay(shop.reopenUntil)}.</p>
          <button type="submit">Riapri il negozio</button>
        </form>
      )}
    </Section>
  );
}

export function ShopDetailView({
  summary,
  stripeCustomerUrl,
  notice,
  actions,
}: {
  summary: ShopSummaryData;
  stripeCustomerUrl: string | null;
  notice: PanelNotice;
  actions: ShopDetailActions;
}) {
  const { shop, billing, modules, invoices } = summary;
  return (
    <main>
      <h1>{shop.name}</h1>
      <NoticeMessage notice={notice} />
      <ShopSection shop={shop} />
      <FiscalSection shop={shop} />
      <BillingSection
        shopId={shop.id}
        shopClosed={shop.status === 'closed'}
        billing={billing}
        stripeCustomerUrl={stripeCustomerUrl}
        changePlan={actions.changePlan}
      />
      <ModulesSection
        shop={shop}
        modules={modules}
        grantModule={actions.grantModule}
        revokeModule={actions.revokeModule}
      />
      <InvoicesSection invoices={invoices} />
      <OwnerSection shop={shop} resendInvite={actions.resendInvite} />
      <ClosingSection shop={shop} closeShop={actions.closeShop} reopenShop={actions.reopenShop} />
    </main>
  );
}
