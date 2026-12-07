// Registrazione degli eventi del webhook di Stripe (05 §Endpoint, BIL-006; BIL-T02). Con il client dell'app
// (app_user, che ha solo EXECUTE su stripe_event_record, nessun permesso su stripe_events) e senza contesto di negozio:
// il webhook non ne ha. Gli errori escono come DbError, senza il `detail` di pg (00 §4.2); l'ascolto degli errori della
// connessione e la sua distruzione li fa `pool.query` di pg-pool.
import { getPool } from './client';
import { toDbError } from './errors';

/**
 * Registra l'evento (id, tipo e cliente, nullo per gli eventi senza cliente) con stripe_event_record. Restituisce
 * true se l'evento non è ancora elaborato, nuovo o già registrato: allora il webhook accoda billing.sync.
 */
export async function recordStripeEvent(id: string, type: string, customerId: string | null): Promise<boolean> {
  try {
    const result = await getPool().query<{ pending: boolean }>(
      'SELECT public.stripe_event_record($1::text, $2::text, $3::text) AS pending',
      [id, type, customerId],
    );
    return result.rows[0]?.pending === true;
  } catch (error) {
    throw toDbError(error);
  }
}
