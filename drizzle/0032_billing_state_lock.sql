-- billing_state_for_update (05 §Lavoro `billing.sync`, passi 3–7; 02 §Funzioni di piattaforma, NEG-006; correzione 7
-- della revisione di BIL-T05). SECURITY DEFINER di app_owner, con search_path fisso e nomi qualificati, REVOKE da
-- PUBLIC ed EXECUTE solo ad app_worker (W). È la prima lettura della transazione dei passi 3–7 di billing.sync (e di
-- billing.sweep, BIL-T07): blocca la riga di shops (FOR NO KEY UPDATE, come billing_apply_state, perché le chiavi non
-- cambiano) e poi quella di subscriptions (FOR UPDATE), nello stesso ordine delle altre funzioni, e restituisce lo
-- stato salvato e le date di pagamento. I blocchi restano fino alla fine della transazione, così lettura, calcolo e
-- scrittura dello stato non si intrecciano con admin_reopen_shop o con un'altra scrittura dello stato. Contesto
-- diverso o assente: insufficient_privilege (42501); negozio o riga di subscriptions assenti: invalid_parameter_value
-- (22023). Non scrive niente. Messaggi d'errore senza valori.
CREATE FUNCTION public.billing_state_for_update(p_shop_id uuid)
  RETURNS TABLE (
    status text,
    grace_started_at timestamptz,
    suspended_at timestamptz,
    reopened_at timestamptz,
    last_paid_at timestamptz,
    last_payment_failed_at timestamptz
  )
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    DECLARE
      v_status text;
      v_grace timestamptz;
      v_suspended timestamptz;
      v_reopened timestamptz;
    BEGIN
      IF public.app_shop_id() IS NULL OR p_shop_id IS DISTINCT FROM public.app_shop_id() THEN
        RAISE EXCEPTION 'billing_state_for_update: il negozio non è quello del contesto' USING ERRCODE = '42501';
      END IF;
      SELECT s.status, s.grace_started_at, s.suspended_at, s.reopened_at
        INTO v_status, v_grace, v_suspended, v_reopened
        FROM public.shops AS s
       WHERE s.id = p_shop_id
         FOR NO KEY UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'billing_state_for_update: negozio inesistente' USING ERRCODE = '22023';
      END IF;
      RETURN QUERY
        SELECT v_status, v_grace, v_suspended, v_reopened, sub.last_paid_at, sub.last_payment_failed_at
          FROM public.subscriptions AS sub
         WHERE sub.shop_id = p_shop_id
           FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'billing_state_for_update: il negozio non ha un cliente Stripe' USING ERRCODE = '22023';
      END IF;
    END;
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.billing_state_for_update(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.billing_state_for_update(uuid) TO app_worker;
