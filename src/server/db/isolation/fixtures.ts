// Fixture inerti dei test di separazione (02 NEG-T05, nota (2) del piano; NEG-004): le usano i test di
// tests/integration/app/ e isolation-check (BIL-T09), così test e controllo in produzione scrivono gli stessi dati.
// Si scrivono con il ruolo proprietario, che chi chiama passa come parametro: questo file non importa nessun client né
// pg (00 R-DATI-3). Sono inerti: negozio trial appena creato, nessun id Stripe, nessun lavoro in coda.
// Ogni compito che crea una tabella con shop_id aggiunge qui la sua fixture: il test di separazione fallisce per una
// tabella con shop_id senza fixture.

/** Il client del proprietario, come tipo strutturale: Pool e PoolClient di pg lo soddisfano. */
export interface OwnerClient {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

/** Un negozio creato dalle fixture, con l'utente che ne usa il contesto. */
export interface FixtureShop {
  readonly id: string;
  readonly subdomain: string;
  readonly userId: string;
}

export interface FixtureShopOptions {
  /** Il sottodominio, valido per NEG-001: i test usano negozio-a e negozio-b, isolation-check sottodomini suoi. */
  subdomain: string;
  name: string;
  /** L'id dell'utente del negozio, diverso per ogni negozio: la fixture di memberships ne crea la riga di "user". */
  userId: string;
  /** I negozi di isolation-check sono negozi di collaudo (is_test). */
  isTest?: boolean;
  /** I negozi di isolation-check hanno purge_requested_at, così i lavori pianificati li escludono. */
  purgeRequested?: boolean;
}

/** Crea la riga di shops: stato trial, nessun dato fiscale, nessun id Stripe. */
export async function createFixtureShop(owner: OwnerClient, options: FixtureShopOptions): Promise<FixtureShop> {
  const result = await owner.query(
    `INSERT INTO public.shops (name, subdomain, status, is_test, purge_requested_at)
     VALUES ($1, $2, 'trial', $3::boolean, CASE WHEN $4::boolean THEN now() END)
     RETURNING id::text AS id`,
    [options.name, options.subdomain, options.isTest ?? false, options.purgeRequested ?? false],
  );
  const [row] = result.rows as { id?: unknown }[];
  if (typeof row?.id !== 'string') throw new Error('createFixtureShop: la riga di shops non è stata creata.');
  return { id: row.id, subdomain: options.subdomain, userId: options.userId };
}

/** Scrive i dati del negozio in una tabella con shop_id. */
export type ShopDataFixture = (owner: OwnerClient, shop: FixtureShop) => Promise<void>;

/** Una fixture per ogni tabella con shop_id diversa da shops, per nome della tabella. */
export const SHOP_DATA_FIXTURES: Readonly<Record<string, ShopDataFixture>> = {
  audit_log: async (owner, shop) => {
    await owner.query(
      `INSERT INTO public.audit_log (shop_id, actor_type, actor_user_id, action, object_type)
       VALUES ($1::uuid, 'user', $2, 'fixture_isolation', 'fixture')`,
      [shop.id, shop.userId],
    );
  },
  // ACC-T01: la membership dell'utente del negozio, con il ruolo owner. memberships.user_id è una chiave esterna verso
  // "user": la fixture crea anche l'utente (senza password né sessioni, quindi inerte), se non c'è già, perché lo stesso
  // utente può essere membro di più negozi. In isolation-check (BIL-T09) gli utenti li cancella purge_shop alla pulizia:
  // restano senza membership e non stanno in platform_admins.
  memberships: async (owner, shop) => {
    await owner.query(
      `INSERT INTO public."user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
       VALUES ($1, 'Utente delle fixture', $1 || '@fixture.invalid', false, now(), now())
       ON CONFLICT ("id") DO NOTHING`,
      [shop.userId],
    );
    await owner.query(
      `INSERT INTO public.memberships (shop_id, user_id, role, active) VALUES ($1::uuid, $2, 'owner', true)`,
      [shop.id, shop.userId],
    );
  },
  // ACC-T06, punto (2)(c) del piano: un invito già scaduto (inerte: invitation_lookup e invitation_claim non lo
  // trovano), con l'hash di un valore casuale che nessun link contiene.
  invitations: async (owner, shop) => {
    await owner.query(
      `INSERT INTO public.invitations (shop_id, email, role, token_hash, invited_by, expires_at)
       VALUES ($1::uuid, 'invitato@fixture.invalid', 'manager',
               encode(sha256(convert_to(gen_random_uuid()::text, 'UTF8')), 'hex'), $2, now() - interval '1 day')`,
      [shop.id, shop.userId],
    );
  },
  // ACC-T06, punto (2)(c) del piano (08 OPS-048): un'accettazione della versione `fixture`, che non è mai la versione
  // corrente delle condizioni (src/config/terms.ts); id e accepted_at dai DEFAULT.
  terms_acceptances: async (owner, shop) => {
    await owner.query(
      `INSERT INTO public.terms_acceptances (shop_id, user_id, version, clauses)
       VALUES ($1::uuid, $2, 'fixture', '["fixture"]'::jsonb)`,
      [shop.id, shop.userId],
    );
  },
  // OPS-T08, decisione 1 del piano: un'esportazione già expired, senza chiave: inerte, perché non è in corso (né
  // shops_to_purge né l'indice exports_one_active la contano) ed exports_to_expire non restituisce le expired.
  exports: async (owner, shop) => {
    await owner.query(`INSERT INTO public.exports (shop_id, requested_by, status) VALUES ($1::uuid, $2, 'expired')`, [
      shop.id,
      shop.userId,
    ]);
  },
  // MOD-T02, nota (3) del piano: un omaggio di `cassa` già finito (dall'altro ieri a ieri), inerte: non attiva il modulo
  // e trials_ending non lo prenota (prende solo le prove). Il codice esiste in `modules`, che src/migrate.ts allinea
  // al registro prima di isolation-check.
  shop_modules: async (owner, shop) => {
    await owner.query(
      `INSERT INTO public.shop_modules (shop_id, module_code, source, starts_at, ends_at, created_by)
       VALUES ($1::uuid, 'cassa', 'gift', now() - interval '2 days', now() - interval '1 day', $2)`,
      [shop.id, shop.userId],
    );
  },
  // BIL-T02: la riga dell'abbonamento senza nessun id Stripe (né cliente, né sessione, né abbonamento), inerte:
  // shop_id_for_stripe_customer non la trova, e per i lavori di fatturazione vale come un negozio senza abbonamento.
  subscriptions: async (owner, shop) => {
    await owner.query(`INSERT INTO public.subscriptions (shop_id) VALUES ($1::uuid)`, [shop.id]);
  },
  // BIL-T11 (02 NEG-T05, nota (11)(c); 05, note del piano di BIL-T11): una fattura già accepted, con importo 0, un
  // provider_id e un numero di documento che non sono di nessun fornitore né del contatore: inerte, perché
  // sdi_invoices_pending_status e sdi_invoices_stale non restituiscono le righe accepted. È solo in aggiunta (R-DATI-9):
  // i negozi delle fixture si cancellano con purge_shop, che per un negozio non is_test la copia nell'archivio.
  sdi_invoices: async (owner, shop) => {
    await owner.query(
      `INSERT INTO public.sdi_invoices
         (shop_id, stripe_invoice_id, kind, provider_id, status, amount_cents, bollo_cents, document_number,
          document_date, lines, issued_at)
       VALUES ($1::uuid, 'in_fixture_' || $1, 'invoice', 'fixture-' || $1, 'accepted', 0, 0,
               'F' || replace(gen_random_uuid()::text, '-', ''), current_date,
               '[{"description":"Fixture","amountCents":0}]'::jsonb, now())`,
      [shop.id],
    );
  },
  // NEG-T09, nota (3): 28 byte a zero, inerti e non cifrati. isolation-check usa questa fixture nel servizio migrate,
  // che non ha SHOP_SECRETS_KEY, e nessun codice li decifra; 28 byte rispettano il vincolo sulla lunghezza minima.
  shop_secrets: async (owner, shop) => {
    await owner.query(
      `INSERT INTO public.shop_secrets (shop_id, name, ciphertext)
       VALUES ($1::uuid, 'fixture_isolation', decode(repeat('00', 28), 'hex'))`,
      [shop.id],
    );
  },
};
