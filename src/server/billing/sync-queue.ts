// Accodamento della sincronizzazione con Stripe (05 §Endpoint e §Lavoro `billing.sync`, BIL-006; BIL-T02, nota del
// piano «Accodamento»). Il lavoro porta solo il cliente Stripe; singletonKey = customerId, così la politica singleton
// della coda (src/server/jobs/queues.ts) tiene attiva una sola sincronizzazione per cliente senza scartare gli invii:
// un evento che arriva mentre la sincronizzazione del suo cliente gira resta in coda e viene ripreso dopo. BIL-T05 e
// BIL-T06 lo estendono con `force`.

export const BILLING_SYNC_QUEUE = 'billing.sync';

/** I dati del lavoro billing.sync, come stanno in pgboss.job. */
export interface BillingSyncJobData {
  customerId: string;
}

/** La sola operazione di pg-boss che serve (la ha l'istanza PgBoss). */
export interface BillingSyncSender {
  send(name: string, data: object, options: { singletonKey: string }): Promise<string | null>;
}

/** Accoda billing.sync per il cliente; restituisce l'id del lavoro, o null se pg-boss non l'ha creato. */
export async function enqueueBillingSync(boss: BillingSyncSender, customerId: string): Promise<string | null> {
  const data: BillingSyncJobData = { customerId };
  return boss.send(BILLING_SYNC_QUEUE, data, { singletonKey: customerId });
}
