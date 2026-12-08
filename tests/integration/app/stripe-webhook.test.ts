import { randomBytes } from 'node:crypto';
import Stripe from 'stripe';
import { afterAll, describe, expect, it } from 'vitest';
import { POST } from '@/app/api/webhooks/stripe/route';
import { closeDb } from '@/server/db/client';
import { stopAppBoss } from '@/server/jobs/app-boss';
import { closeRolePools, rolePool } from '../../fixtures/db';

// BIL-005 e BIL-006 con la route vera e il database vero (05 §Endpoint; BIL-T02, nota del piano «Test»). La route
// gira con il client dell'app (DATABASE_URL = TEST_DATABASE_APP_URL, ruolo app_user, senza contesto di negozio) e
// l'istanza pg-boss dell'app (DATABASE_JOBS_URL, app_jobs). Gli eventi si firmano con STRIPE_WEBHOOK_SECRET di
// .env.test (anche il segnaposto: 01 §CI/CD, questi test girano sempre); nessun test chiama Stripe. I controlli
// leggono stripe_events con il proprietario e pgboss.job con app_jobs. Id degli eventi e clienti portano un suffisso
// casuale di questo file; alla fine si tolgono le righe e i lavori.
//
// Accettazione: una firma non valida risponde 400 e non scrive nulla; un evento valido si registra in stripe_events
// (id, tipo, cliente) e accoda billing.sync con { customerId } e singletonKey = customerId; lo stesso evento ripetuto
// prima dell'elaborazione risponde 200, non crea una seconda riga e accoda di nuovo (BIL-006: un evento registrato ma
// non elaborato si riprende quando Stripe lo reinvia); un evento già elaborato risponde 200 senza accodare; un evento
// senza cliente si registra con cliente nullo e non accoda.

const RUN = randomBytes(4).toString('hex');
const EVENT_PREFIX = `evt_bilt02_wh_${RUN}_`;
const CUSTOMER_PREFIX = `cus_bilt02_wh_${RUN}_`;
const eventId = (tag: string) => `${EVENT_PREFIX}${tag}`;
const customer = (tag: string) => `${CUSTOMER_PREFIX}${tag}`;

function secret(): string {
  const value = process.env.STRIPE_WEBHOOK_SECRET;
  if (value === undefined || value === '') throw new Error('Manca STRIPE_WEBHOOK_SECRET in .env.test.');
  return value;
}

/** Il corpo di un evento Stripe come lo manda l'endpoint, con l'oggetto dato. */
function eventBody(id: string, type: string, object: object): string {
  return JSON.stringify({
    id,
    object: 'event',
    api_version: '2026-11-18.endive',
    created: Math.floor(Date.now() / 1000),
    livemode: false,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    type,
    data: { object },
  });
}

/** Chiama la route con il corpo grezzo e l'intestazione stripe-signature (predefinita: firmata con il segreto). */
async function call(payload: string, header?: string | null): Promise<Response> {
  const signature =
    header === undefined ? Stripe.webhooks.generateTestHeaderString({ payload, secret: secret() }) : header;
  const headers: Record<string, string> = { 'content-type': 'application/json; charset=utf-8' };
  if (signature !== null) headers['stripe-signature'] = signature;
  return POST(new Request('http://localhost:3000/api/webhooks/stripe', { method: 'POST', headers, body: payload }));
}

const invoicePaid = (id: string, customerId: string) =>
  eventBody(id, 'invoice.paid', { id: `in_${id}`, object: 'invoice', customer: customerId });

async function eventRows(id: string) {
  const result = await rolePool('owner').query<{
    id: string;
    type: string;
    customer_id: string | null;
    processed_at: Date | null;
    attempts: number;
  }>('SELECT id, type, customer_id, processed_at, attempts FROM public.stripe_events WHERE id = $1', [id]);
  return result.rows;
}

/** I lavori billing.sync del cliente: dati e singletonKey. */
async function syncJobs(customerId: string) {
  const result = await rolePool('jobs').query<{ data: unknown; singleton_key: string | null }>(
    `SELECT data, singleton_key FROM pgboss.job
      WHERE name = 'billing.sync' AND (singleton_key = $1 OR data->>'customerId' = $1)
      ORDER BY created_on`,
    [customerId],
  );
  return result.rows;
}

/** I lavori billing.sync di questo file, o senza cliente (non dovrebbero esistere). */
async function syncJobsWithoutCustomer(): Promise<number> {
  const result = await rolePool('jobs').query<{ n: number }>(
    `SELECT count(*)::int AS n FROM pgboss.job
      WHERE name = 'billing.sync' AND (data->>'customerId' IS NULL OR singleton_key IS NULL)`,
  );
  return result.rows[0]?.n ?? 0;
}

afterAll(async () => {
  await rolePool('owner').query('DELETE FROM public.stripe_events WHERE id LIKE $1', [`${EVENT_PREFIX}%`]);
  await rolePool('jobs').query(
    `DELETE FROM pgboss.job WHERE name = 'billing.sync' AND (singleton_key LIKE $1 OR data->>'customerId' LIKE $1)`,
    [`${CUSTOMER_PREFIX}%`],
  );
  await stopAppBoss();
  await closeDb();
  await closeRolePools();
});

describe('POST /api/webhooks/stripe con il database vero', () => {
  it('BIL-005: senza firma, con una firma di un altro segreto o con un corpo cambiato risponde 400 e non scrive nulla', async () => {
    const id = eventId('firma');
    const cus = customer('firma');
    const payload = invoicePaid(id, cus);
    const otherSecret = Stripe.webhooks.generateTestHeaderString({ payload, secret: `${secret()}-diverso` });
    const signed = Stripe.webhooks.generateTestHeaderString({ payload, secret: secret() });
    for (const [label, response] of [
      ['senza firma', await call(payload, null)],
      ['altro segreto', await call(payload, otherSecret)],
      ['corpo cambiato', await call(payload.replace(cus, customer('altro')), signed)],
    ] as const) {
      expect(response.status, label).toBe(400);
      expect(await response.text(), label).toBe('');
    }
    expect(await eventRows(id)).toEqual([]);
    expect(await syncJobs(cus)).toEqual([]);
    expect(await syncJobs(customer('altro'))).toEqual([]);
  });

  it('BIL-006: un evento valido si registra con id, tipo e cliente e accoda un lavoro billing.sync con { customerId } e singletonKey uguale al cliente', async () => {
    const id = eventId('valido');
    const cus = customer('valido');
    const response = await call(invoicePaid(id, cus));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('');

    expect(await eventRows(id)).toEqual([
      { id, type: 'invoice.paid', customer_id: cus, processed_at: null, attempts: 0 },
    ]);
    expect(await syncJobs(cus)).toEqual([{ data: { customerId: cus }, singleton_key: cus }]);
  });

  it('BIL-006: il cliente espanso in un oggetto si registra e si accoda con il suo id', async () => {
    const id = eventId('espanso');
    const cus = customer('espanso');
    const payload = eventBody(id, 'customer.subscription.updated', {
      id: `sub_${id}`,
      object: 'subscription',
      customer: { id: cus, object: 'customer' },
    });
    expect((await call(payload)).status).toBe(200);
    expect(await eventRows(id)).toMatchObject([{ type: 'customer.subscription.updated', customer_id: cus }]);
    expect(await syncJobs(cus)).toEqual([{ data: { customerId: cus }, singleton_key: cus }]);
  });

  it('BIL-006: lo stesso evento ripetuto prima dell’elaborazione risponde 200, non crea una seconda riga e accoda di nuovo billing.sync', async () => {
    const id = eventId('ripetuto');
    const cus = customer('ripetuto');
    const payload = invoicePaid(id, cus);
    expect((await call(payload)).status).toBe(200);
    expect((await call(payload)).status).toBe(200);
    expect(await eventRows(id)).toHaveLength(1);
    expect(await syncJobs(cus)).toEqual([
      { data: { customerId: cus }, singleton_key: cus },
      { data: { customerId: cus }, singleton_key: cus },
    ]);
  });

  it('BIL-006: un evento già elaborato risponde 200 senza corpo, senza accodare e senza cambiare la riga', async () => {
    const id = eventId('elaborato');
    const cus = customer('elaborato');
    const payload = invoicePaid(id, cus);
    expect((await call(payload)).status).toBe(200);
    await rolePool('owner').query('UPDATE public.stripe_events SET processed_at = now() WHERE id = $1', [id]);
    const before = await eventRows(id);

    const response = await call(payload);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('');
    expect(await eventRows(id)).toEqual(before);
    expect(await syncJobs(cus)).toHaveLength(1);
  });

  it('BIL-006: un evento senza cliente (una contestazione) si registra con cliente nullo, risponde 200 e non accoda', async () => {
    const id = eventId('contestazione');
    const before = await syncJobsWithoutCustomer();
    const payload = eventBody(id, 'charge.dispute.created', {
      id: `dp_${id}`,
      object: 'dispute',
      charge: `ch_${id}`,
      status: 'needs_response',
    });
    const response = await call(payload);
    expect(response.status).toBe(200);
    expect(await eventRows(id)).toEqual([
      { id, type: 'charge.dispute.created', customer_id: null, processed_at: null, attempts: 0 },
    ]);
    expect(await syncJobsWithoutCustomer()).toBe(before);
  });
});
