import { randomBytes, randomUUID } from 'node:crypto';
import { DeleteObjectCommand, ListObjectVersionsCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type Stripe from 'stripe';
import { afterAll, expect, it } from 'vitest';
import { createAdminPurgeTestShopsCommand } from '@/cli/commands/admin-purge-test-shops';
import { type CliIo, runCli } from '@/cli/run';
import { stripeLookupKey } from '@/config/plans';
import { createStripeClient } from '@/server/billing/stripe-client';
import { createFixtureShop, type FixtureShop, SHOP_DATA_FIXTURES } from '@/server/db/isolation/fixtures';
import { closeRolePools, rolePool, testDatabaseUrl } from '../../fixtures/db';
import { deleteTestShops } from '../../fixtures/shops';
import { validCliEnv } from '../../fixtures/env';
import { describeStripe } from '../../fixtures/stripe';

// Il comando admin:purge-test-shops contro la sandbox Stripe della postazione (05, riga di BIL-T09: «annulla prima su
// Stripe (chiave sk_test_, rifiutata se contiene ancora CAMBIA) gli abbonamenti di test dei negozi di prova [...]; un
// abbonamento non nullo che in modalità test risulta resource_missing fa saltare e segnalare il negozio, che non viene
// cancellato»; BIL-013; note del piano di BIL-T09, decisioni 5 e 6; test Stripe con describeStripe, 01 §CI/CD). Il
// comando è quello vero, createAdminPurgeTestShopsCommand() senza dipendenze iniettate: client Stripe vero con la
// chiave sk_test_ di .env.test e cancellazione vera dei file nel bucket versionato dell'emulatore S3 (variabili S3_* di
// .env.test), eseguito con runCli e l'ambiente del CLI (proprietario del database dei test), sempre con --ids e i soli
// negozi di questo file. Prerequisito: `stripe:seed` lanciato nella sandbox della postazione (prezzi correnti).
// (A) Un negozio di prova con un cliente e un abbonamento attivo della sandbox (carta di prova buona, prezzo corrente
// di bottega) nella sua riga di subscriptions: il comando annulla l'abbonamento su Stripe, poi cancella i file e il
// negozio ed esce con 0; Stripe dà l'abbonamento canceled.
// (B) Un negozio di prova il cui abbonamento ha un id che la sandbox non conosce (resource_missing, come dopo la
// scadenza dei test clock): il comando lo salta con il suggerimento `billing:reset-customer <id>` ed esce con 3; il
// negozio, la sua riga di subscriptions e i suoi file restano, purge_requested_at torna nullo con la riga di ritiro.
// Alla fine si annullano gli abbonamenti rimasti e si cancellano i clienti della sandbox, poi i negozi rimasti, i loro
// utenti, le righe di piattaforma che li hanno come oggetto e i file rimasti sotto i loro prefissi.

const NAME = 'admin:purge-test-shops';
const RUN = randomBytes(4).toString('hex');
const S3_VARIABLES = ['S3_ENDPOINT', 'S3_REGION', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'] as const;
type S3Variable = (typeof S3_VARIABLES)[number];

const owner = () => rolePool('owner');
const shops: FixtureShop[] = [];
const customers: string[] = [];
const prefixes = new Set<string>();
let s3Client: S3Client | undefined;

function stripe(): Stripe {
  return createStripeClient(process.env.STRIPE_SECRET_KEY ?? '');
}

afterAll(async () => {
  try {
    for (const id of customers) {
      for await (const sub of stripe().subscriptions.list({ customer: id, status: 'all', limit: 100 })) {
        if (sub.status !== 'canceled' && sub.status !== 'incomplete_expired')
          await stripe().subscriptions.cancel(sub.id);
      }
      await stripe().customers.del(id);
    }
  } finally {
    try {
      const ids = shops.map((shop) => shop.id);
      await owner().query('DELETE FROM public.audit_log WHERE shop_id IS NULL AND object_id = ANY($1::text[])', [ids]);
      // Le righe delle tabelle con shop_id seguono il negozio (ON DELETE CASCADE); da BIL-T11 i negozi con righe di
      // sdi_invoices li cancella purge_shop (deleteTestShops); poi gli utenti delle fixture.
      await deleteTestShops(owner(), ids);
      await owner().query('DELETE FROM public."user" WHERE "id" = ANY($1::text[])', [shops.map((shop) => shop.userId)]);
      for (const prefix of prefixes) await removeAllVersions(prefix);
    } finally {
      s3Client?.destroy();
      await closeRolePools();
    }
  }
});

async function currentPrice(): Promise<Stripe.Price> {
  const key = stripeLookupKey('plan', 'bottega');
  const price = (await stripe().prices.list({ lookup_keys: [key], active: true })).data[0];
  if (price === undefined) {
    throw new Error(`Nella sandbox manca il prezzo ${key}: lancia prima bash .claude/hooks/gabbia.sh cli stripe:seed.`);
  }
  return price;
}

/** Le variabili S3_* di .env.test; un errore nomina la variabile, mai il valore. */
function s3Env(): Record<S3Variable, string> {
  const env = {} as Record<S3Variable, string>;
  for (const name of S3_VARIABLES) {
    const value = process.env[name];
    if (value === undefined || value === '') {
      throw new Error(`Manca ${name} in .env.test: confrontalo con .env.test.example.`);
    }
    env[name] = value;
  }
  return env;
}

/** Il client S3 del test, indipendente dal codice provato: stile path verso l'emulatore, checksum solo se richiesti. */
function s3(): S3Client {
  if (s3Client === undefined) {
    const env = s3Env();
    s3Client = new S3Client({
      endpoint: env.S3_ENDPOINT,
      region: env.S3_REGION,
      credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY },
      forcePathStyle: true,
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
  }
  return s3Client;
}

const filesPrefix = (shopId: string) => `shops/${shopId}/`;

/** Le versioni e i delete marker sotto il prefisso, come «versione|marker <chiave> <id della versione>», in ordine. */
async function versionsUnder(prefix: string): Promise<string[]> {
  const page = await s3().send(
    new ListObjectVersionsCommand({ Bucket: s3Env().S3_BUCKET, Prefix: prefix, MaxKeys: 1000 }),
  );
  if (page.IsTruncated === true) throw new Error('Troppe versioni sotto il prefisso di un negozio di prova.');
  return [
    ...(page.Versions ?? []).map((entry) => `versione ${entry.Key} ${entry.VersionId}`),
    ...(page.DeleteMarkers ?? []).map((entry) => `marker ${entry.Key} ${entry.VersionId}`),
  ].sort();
}

/** Alla fine: ogni versione e ogni delete marker rimasti sotto il prefisso. */
async function removeAllVersions(prefix: string): Promise<void> {
  const bucket = s3Env().S3_BUCKET;
  const page = await s3().send(new ListObjectVersionsCommand({ Bucket: bucket, Prefix: prefix, MaxKeys: 1000 }));
  for (const entry of [...(page.Versions ?? []), ...(page.DeleteMarkers ?? [])]) {
    await s3().send(new DeleteObjectCommand({ Bucket: bucket, Key: entry.Key, VersionId: entry.VersionId }));
  }
}

/**
 * Un negozio di prova (is_test) delle fixture inerti, con sottodominio e utente casuali, una riga in ogni tabella con
 * shop_id e due versioni di un file sotto shops/<id>/.
 */
async function newShop(label: string): Promise<FixtureShop> {
  const shop = await createFixtureShop(owner(), {
    subdomain: `bil-t09-${label}-${randomBytes(4).toString('hex')}`,
    name: `Negozio ${label}`,
    userId: `bilt09-${label}-${randomUUID()}`,
    isTest: true,
  });
  shops.push(shop);
  for (const fixture of Object.values(SHOP_DATA_FIXTURES)) await fixture(owner(), shop);
  const prefix = filesPrefix(shop.id);
  prefixes.add(prefix);
  for (const body of ['prima versione', 'seconda versione']) {
    await s3().send(new PutObjectCommand({ Bucket: s3Env().S3_BUCKET, Key: `${prefix}documenti/uno.txt`, Body: body }));
  }
  return shop;
}

/** Scrive cliente, abbonamento e stato Stripe nella riga di subscriptions del negozio (creata dalle fixture). */
async function attachStripe(shopId: string, customerId: string, subscriptionId: string, status: string) {
  const result = await owner().query(
    `UPDATE public.subscriptions SET stripe_customer_id = $2, stripe_subscription_id = $3, stripe_status = $4
      WHERE shop_id = $1::uuid`,
    [shopId, customerId, subscriptionId, status],
  );
  if (result.rowCount !== 1) throw new Error('Manca la riga di subscriptions del negozio di prova.');
}

/** Le righe di shops e subscriptions del negozio (JSON) e i suoi file, da confrontare prima e dopo. */
async function snapshot(shopId: string) {
  const shop = await owner().query<{ row: unknown }>(
    'SELECT to_jsonb(s) AS row FROM public.shops AS s WHERE s.id = $1::uuid',
    [shopId],
  );
  const subscription = await owner().query<{ row: unknown }>(
    'SELECT to_jsonb(s) AS row FROM public.subscriptions AS s WHERE s.shop_id = $1::uuid',
    [shopId],
  );
  return {
    shop: shop.rows[0]?.row ?? null,
    subscription: subscription.rows[0]?.row ?? null,
    files: await versionsUnder(filesPrefix(shopId)),
  };
}

/** Le azioni delle righe di piattaforma (shop_id nullo) che hanno il negozio come oggetto, in ordine. */
async function platformActions(shopId: string): Promise<string[]> {
  const result = await owner().query<{ action: string }>(
    `SELECT action FROM public.audit_log WHERE shop_id IS NULL AND object_id = $1 ORDER BY created_at, id`,
    [shopId],
  );
  return result.rows.map((row) => row.action);
}

/** Esegue il comando vero con runCli, l'ambiente del CLI dei test, la chiave della sandbox e l'emulatore S3. */
async function run(args: readonly string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = { out: (line) => out.push(line), err: (line) => err.push(line) };
  const env = {
    ...validCliEnv(),
    ...s3Env(),
    DATABASE_OWNER_URL: testDatabaseUrl('owner'),
    STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY ?? '',
  };
  const code = await runCli([NAME, ...args], env, { [NAME]: createAdminPurgeTestShopsCommand() }, io);
  return { code, out: out.join('\n'), err: err.join('\n') };
}

/**
 * Il comando non scrive mai la chiave della sandbox. Si chiama subito dopo run(), prima di ogni altra asserzione su out
 * ed err, e controlla solo valori booleani: un fallimento non stampa né la chiave vera di .env.test né l'uscita che la
 * contiene, e le asserzioni successive stampano soltanto un'uscita già controllata.
 */
function expectNoKey(result: { out: string; err: string }): void {
  const key = process.env.STRIPE_SECRET_KEY ?? '';
  expect(key === '', 'STRIPE_SECRET_KEY vuota').toBe(false);
  expect(`${result.out}\n${result.err}`.includes(key), 'la chiave della sandbox è nell’uscita del comando').toBe(false);
}

describeStripe('admin:purge-test-shops contro la sandbox Stripe (05, riga di BIL-T09; decisione 6 del piano)', () => {
  it(
    'BIL-013: un negozio di prova con un abbonamento attivo della sandbox: il comando annulla l’abbonamento su Stripe, poi cancella i file e il negozio; uscita 0',
    { timeout: 180_000 },
    async () => {
      const price = await currentPrice();
      const shop = await newShop('st-attivo');
      const customer = await stripe().customers.create({ metadata: { shop_id: shop.id, test: `bilt09-${RUN}` } });
      customers.push(customer.id);
      const card = await stripe().paymentMethods.attach('pm_card_visa', { customer: customer.id });
      const subscription = await stripe().subscriptions.create({
        customer: customer.id,
        default_payment_method: card.id,
        items: [{ price: price.id }],
      });
      expect(subscription.status).toBe('active');
      await attachStripe(shop.id, customer.id, subscription.id, subscription.status);
      expect((await snapshot(shop.id)).files).toHaveLength(2);

      const result = await run(['--ids', shop.id]);

      expectNoKey(result);
      expect(result.code).toBe(0);
      expect(result.out).toContain(`${shop.id}: cancellato.`);
      expect(result.out).toContain('admin:purge-test-shops: 1 cancellati, 0 saltati.');
      expect((await stripe().subscriptions.retrieve(subscription.id)).status).toBe('canceled');
      expect(await snapshot(shop.id)).toEqual({ shop: null, subscription: null, files: [] });
      expect(await platformActions(shop.id)).toEqual(['test_shop_purge_requested', 'shop_purged']);
    },
  );

  it(
    'BIL-013: un negozio di prova con un abbonamento che la sandbox non conosce (resource_missing) è saltato con il suggerimento billing:reset-customer e resta intatto, con la riga di subscriptions, i file e purge_requested_at di nuovo nullo; uscita 3',
    { timeout: 120_000 },
    async () => {
      const shop = await newShop('st-ignoto');
      const suffix = randomBytes(12).toString('hex');
      await attachStripe(shop.id, `cus_${suffix}`, `sub_${suffix}`, 'active');
      const before = await snapshot(shop.id);

      const result = await run(['--ids', shop.id]);

      expectNoKey(result);
      expect(result.code).toBe(3);
      const line = result.err.split('\n').find((text) => text.startsWith(`${shop.id}: saltato:`));
      expect(line).toContain(`billing:reset-customer ${shop.id}`);
      expect(result.out).toContain('admin:purge-test-shops: 0 cancellati, 1 saltati.');
      expect(await snapshot(shop.id)).toEqual(before);
      expect(await platformActions(shop.id)).toEqual(['test_shop_purge_requested', 'test_shop_purge_withdrawn']);
    },
  );
});
