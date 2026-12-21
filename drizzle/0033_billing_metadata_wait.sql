-- stripe_events_mark con la terza attesa (05 §Lavoro `billing.sync`, passi 1, 2 e 8; 02 §Funzioni di piattaforma;
-- correzione 13 della seconda revisione di BIL-T05). Stessa firma e stesso corpo della migrazione 0031, più
-- customer_metadata_mismatch fra gli errori che con processed falso non incrementano attempts: con metadata.shop_id
-- del cliente Stripe diverso dal negozio gli eventi aspettano l'intervento a mano, come con multiple_subscriptions, e
-- non si esauriscono. CREATE OR REPLACE lascia proprietario e permessi; REVOKE e GRANT si ripetono per chiarezza.
CREATE OR REPLACE FUNCTION public.stripe_events_mark(p_updates jsonb)
  RETURNS void
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    DECLARE
      r record;
      v_processed boolean;
      v_error text;
    BEGIN
      IF p_updates IS NULL OR jsonb_typeof(p_updates) <> 'object' THEN
        RAISE EXCEPTION 'stripe_events_mark: aggiornamenti non validi' USING ERRCODE = '22023';
      END IF;
      FOR r IN SELECT u.key, u.value FROM jsonb_each(p_updates) AS u(key, value) LOOP
        IF jsonb_typeof(r.value) <> 'object' THEN
          RAISE EXCEPTION 'stripe_events_mark: aggiornamento non valido' USING ERRCODE = '22023';
        END IF;
        v_processed := COALESCE((r.value ->> 'processed')::boolean, false);
        v_error := r.value ->> 'error';
        UPDATE public.stripe_events AS e
           SET invoice_id = COALESCE(r.value ->> 'invoice_id', e.invoice_id),
               charge_id = COALESCE(r.value ->> 'charge_id', e.charge_id),
               refund_id = COALESCE(r.value ->> 'refund_id', e.refund_id),
               created_at_stripe = COALESCE((r.value ->> 'created_at_stripe')::timestamptz, e.created_at_stripe),
               paid_at = COALESCE((r.value ->> 'paid_at')::timestamptz, e.paid_at),
               failed_at = COALESCE((r.value ->> 'failed_at')::timestamptz, e.failed_at),
               dispute_id = COALESCE(r.value ->> 'dispute_id', e.dispute_id),
               amount_cents = COALESCE((r.value ->> 'amount_cents')::integer, e.amount_cents),
               processed_at = CASE WHEN v_processed THEN COALESCE(e.processed_at, now()) ELSE e.processed_at END,
               error = CASE WHEN r.value ? 'error' THEN v_error ELSE e.error END,
               attempts = e.attempts + CASE
                 WHEN v_error IS NULL THEN 0
                 WHEN v_error IN ('multiple_subscriptions', 'invoice_not_issued', 'customer_metadata_mismatch')
                   AND NOT v_processed THEN 0
                 ELSE 1
               END
         WHERE e.id = r.key;
      END LOOP;
    END;
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.stripe_events_mark(jsonb) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.stripe_events_mark(jsonb) TO app_worker;
