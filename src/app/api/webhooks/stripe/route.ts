// POST /api/webhooks/stripe (05 §Endpoint, BIL-005, BIL-006; BIL-T02): gli eventi delle sandbox e dell'account
// Stripe. La logica sta in src/server/billing/webhook.ts; qui solo i collegamenti: il segreto dell'ambiente (validato
// all'avvio dell'app), la registrazione con stripe_event_record (src/server/db/) e l'accodamento di billing.sync con
// l'istanza pg-boss dell'app.
import { enqueueBillingSync } from '@/server/billing/sync-queue';
import { handleStripeWebhook } from '@/server/billing/webhook';
import { recordStripeEvent } from '@/server/db/stripe-events';
import { getAppBoss } from '@/server/jobs/app-boss';

export const runtime = 'nodejs';

export async function POST(request: Request): Promise<Response> {
  return handleStripeWebhook(request, {
    secret: process.env.STRIPE_WEBHOOK_SECRET ?? '',
    record: recordStripeEvent,
    enqueue: async (customerId) => enqueueBillingSync(await getAppBoss(), customerId),
  });
}
