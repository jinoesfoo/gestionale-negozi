-- shops_in_billing_sweep() con suspended_at solo per i negozi sospesi (correzione 1 della revisione di BIL-T07, 05
-- BIL-T07; 02 §Funzioni di piattaforma, riga 144). computeBillingState non azzera shops.suspended_at quando un negozio
-- passa da suspended a payment_failed (per esempio un abbonamento paused o unpaid che torna past_due): con la data
-- rimasta, billing.sweep annullerebbe su Stripe l'abbonamento di un negozio in tolleranza. Per i negozi payment_failed
-- la colonna è quindi nulla; il resto è come in 0034 (stessa firma, stesse proprietà). Migrazione nuova e non una
-- modifica della 0034, che è già applicata nei database di sviluppo. CREATE OR REPLACE conserva proprietario e
-- permessi; REVOKE e GRANT si ripetono comunque, per leggibilità.
CREATE OR REPLACE FUNCTION public.shops_in_billing_sweep()
  RETURNS TABLE (shop_id uuid, stripe_customer_id text, stripe_subscription_id text, suspended_at timestamptz)
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT s.id,
           sub.stripe_customer_id,
           sub.stripe_subscription_id,
           CASE WHEN s.status = 'suspended' THEN s.suspended_at END
      FROM public.shops AS s
      LEFT JOIN public.subscriptions AS sub ON sub.shop_id = s.id
     WHERE s.status IN ('payment_failed', 'suspended')
       AND NOT (s.is_test AND s.purge_requested_at IS NOT NULL)
     ORDER BY s.id
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.shops_in_billing_sweep() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.shops_in_billing_sweep() TO app_worker;
