-- shops_in_billing_sweep(): i negozi del controllo orario billing.sweep (05 §Lavori periodici, BIL-011 e BIL-012; 02
-- §Funzioni di piattaforma, righe 116 e 144; note del piano di BIL-T07). Una riga (shop_id, stripe_customer_id,
-- stripe_subscription_id, suspended_at) per ogni negozio payment_failed o suspended, con il cliente e l'abbonamento
-- della riga di subscriptions (nulli se la riga manca o li ha nulli): billing.sweep accoda per ciascuno la
-- sincronizzazione forzata e, per i sospesi oltre suspendedDaysBeforeClose, annulla prima l'abbonamento su Stripe,
-- senza altre letture. Esclusi solo i negozi is_test con purge_requested_at impostato (i negozi del controllo di
-- separazione e quelli di prova da cancellare); un is_test senza, come quello del collaudo, entra.
-- La chiama solo app_worker, senza contesto di negozio: SECURITY DEFINER di app_owner, che legge oltre la RLS. Sola
-- lettura, nessun parametro.
CREATE FUNCTION public.shops_in_billing_sweep()
  RETURNS TABLE (shop_id uuid, stripe_customer_id text, stripe_subscription_id text, suspended_at timestamptz)
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT s.id, sub.stripe_customer_id, sub.stripe_subscription_id, s.suspended_at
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
