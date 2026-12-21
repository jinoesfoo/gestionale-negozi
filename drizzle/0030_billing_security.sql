-- Permessi, RLS e funzioni di piattaforma della fatturazione (05 §Tabelle e §Endpoint, BIL-002, BIL-005, BIL-006;
-- 02 §Policy standard, NEG-006, NEG-012, §Funzioni di piattaforma; 00 R-DATI-4 e R-DATI-5; BIL-T02, note del piano
-- «Migrazioni» e «Funzioni»). Le tabelle e le colonne nascono nella migrazione generata 0029, applicata nella stessa
-- transazione: nessun momento le vede con i permessi predefiniti di roles.sql.tpl. Le colonne suspended_at e
-- failure_reminder_sent_at di shops non ricevono permessi: app_user aggiorna solo le colonne dei dati del negozio, e
-- app_worker nessuna (le scrivono billing_apply_state e admin_reopen_shop).

-- subscriptions: tabella di negozio con la policy standard. app_user e app_worker la leggono e basta: le righe le
-- scrivono solo billing_attach_checkout (qui) e billing_apply_state (BIL-T05).
REVOKE ALL ON public.subscriptions FROM app_user, app_worker;
--> statement-breakpoint
GRANT SELECT ON public.subscriptions TO app_user, app_worker;
--> statement-breakpoint
ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.subscriptions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY shop_isolation ON public.subscriptions
  USING (shop_id = public.app_shop_id())
  WITH CHECK (shop_id = public.app_shop_id());
--> statement-breakpoint

-- stripe_events: tabella di piattaforma, senza shop_id né RLS. Nessun permesso diretto ai ruoli di runtime: si tocca
-- solo con le funzioni (stripe_event_record qui; stripe_events_pending, stripe_events_mark e le altre in BIL-T05).
REVOKE ALL ON public.stripe_events FROM app_user, app_worker;
--> statement-breakpoint

-- shop_id_for_stripe_customer: il negozio del cliente Stripe, o NULL per un cliente sconosciuto o nullo. La usano i
-- lavori di fatturazione, senza contesto di negozio. SECURITY DEFINER di app_owner (BYPASSRLS), search_path fisso,
-- eseguibile solo da app_worker (W).
CREATE FUNCTION public.shop_id_for_stripe_customer(p_customer text)
  RETURNS uuid
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT s.shop_id FROM public.subscriptions AS s WHERE s.stripe_customer_id = p_customer
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.shop_id_for_stripe_customer(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.shop_id_for_stripe_customer(text) TO app_worker;
--> statement-breakpoint

-- billing_customer_for_shop: il cliente Stripe salvato per il negozio del contesto, o NULL (Checkout, 05 §Endpoint).
-- Con p_shop_id diverso da app_shop_id(), o senza contesto, insufficient_privilege (42501). Blocca sempre prima la
-- riga di shops, con FOR NO KEY UPDATE, poi, se c'è, quella di subscriptions, con FOR UPDATE: lo stesso ordine di
-- billing_apply_state, quindi niente stalli. Due Checkout dello stesso negozio si serializzano: la seconda chiamata
-- aspetta la fine della transazione della prima e poi, con l'istantanea nuova dell'istruzione successiva (la funzione
-- è VOLATILE), legge il cliente che la prima ha salvato con billing_attach_checkout. FOR NO KEY UPDATE e non FOR
-- UPDATE, perché la transazione del Checkout dura quanto le chiamate a Stripe: FOR UPDATE fermerebbe anche gli
-- inserimenti con chiave esterna verso il negozio (righe di registro, membri), che prendono FOR KEY SHARE.
-- shop_touch_activity salta la riga bloccata (SKIP LOCKED). Messaggi d'errore senza valori. SECURITY DEFINER di
-- app_owner, search_path fisso, eseguibile solo da app_user (U).
CREATE FUNCTION public.billing_customer_for_shop(p_shop_id uuid)
  RETURNS text
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    DECLARE
      v_customer text;
    BEGIN
      IF public.app_shop_id() IS NULL OR p_shop_id IS DISTINCT FROM public.app_shop_id() THEN
        RAISE EXCEPTION 'billing_customer_for_shop: il negozio non è quello del contesto'
          USING ERRCODE = '42501';
      END IF;
      PERFORM 1 FROM public.shops AS s WHERE s.id = p_shop_id FOR NO KEY UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'billing_customer_for_shop: negozio inesistente' USING ERRCODE = '22023';
      END IF;
      SELECT sub.stripe_customer_id INTO v_customer
        FROM public.subscriptions AS sub
       WHERE sub.shop_id = p_shop_id
         FOR UPDATE;
      RETURN v_customer;
    END;
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.billing_customer_for_shop(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.billing_customer_for_shop(uuid) TO app_user;
--> statement-breakpoint

-- billing_attach_checkout: salva cliente e sessione del Checkout nella riga di subscriptions del negozio del contesto,
-- creandola se manca, senza mai duplicarla (BIL-002). Con p_shop_id diverso da app_shop_id(), o senza contesto, 42501;
-- con p_customer_id nullo o vuoto, invalid_parameter_value (22023). Blocca nello stesso ordine di
-- billing_customer_for_shop (shops con FOR NO KEY UPDATE, poi subscriptions con FOR UPDATE; nel Checkout la stessa
-- transazione li ha già), poi inserisce o aggiorna. stripe_customer_id si scrive solo se è ancora nullo (la riga nuova,
-- o la riga dopo billing:reset-customer): un cliente diverso da quello salvato dà 22023, e un cliente che è già di un
-- altro negozio dà unique_violation (23505) dall'indice unico. open_checkout_session_id prende il valore passato,
-- anche nullo (billing:test-clock-customer non ha una sessione). Scrittura esente dal registro (08 OPS-020,
-- src/config/audit-exempt.ts): la riga del Checkout è checkout_started, scritta dall'app nella stessa transazione.
-- SECURITY DEFINER di app_owner, search_path fisso, eseguibile solo da app_user (U).
CREATE FUNCTION public.billing_attach_checkout(p_shop_id uuid, p_customer_id text, p_session_id text)
  RETURNS void
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    DECLARE
      v_customer text;
    BEGIN
      IF public.app_shop_id() IS NULL OR p_shop_id IS DISTINCT FROM public.app_shop_id() THEN
        RAISE EXCEPTION 'billing_attach_checkout: il negozio non è quello del contesto'
          USING ERRCODE = '42501';
      END IF;
      IF p_customer_id IS NULL OR p_customer_id = '' THEN
        RAISE EXCEPTION 'billing_attach_checkout: manca il cliente Stripe' USING ERRCODE = '22023';
      END IF;
      PERFORM 1 FROM public.shops AS s WHERE s.id = p_shop_id FOR NO KEY UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'billing_attach_checkout: negozio inesistente' USING ERRCODE = '22023';
      END IF;
      SELECT sub.stripe_customer_id INTO v_customer
        FROM public.subscriptions AS sub
       WHERE sub.shop_id = p_shop_id
         FOR UPDATE;
      IF NOT FOUND THEN
        INSERT INTO public.subscriptions (shop_id, stripe_customer_id, open_checkout_session_id)
        VALUES (p_shop_id, p_customer_id, p_session_id);
        RETURN;
      END IF;
      IF v_customer IS NOT NULL AND v_customer <> p_customer_id THEN
        RAISE EXCEPTION 'billing_attach_checkout: il negozio ha già un altro cliente Stripe' USING ERRCODE = '22023';
      END IF;
      UPDATE public.subscriptions
         SET stripe_customer_id = p_customer_id,
             open_checkout_session_id = p_session_id
       WHERE shop_id = p_shop_id;
    END;
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.billing_attach_checkout(uuid, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.billing_attach_checkout(uuid, text, text) TO app_user;
--> statement-breakpoint

-- stripe_event_record: registra l'evento ricevuto dal webhook (BIL-006): id, tipo e cliente (un cliente vuoto vale
-- NULL), con ON CONFLICT (id) DO NOTHING, così un evento ripetuto non cambia la riga salvata. Restituisce true se
-- l'evento non è ancora elaborato (nuovo, o registrato e non elaborato, per esempio dopo un arresto): allora il
-- webhook accoda billing.sync. Con id o tipo nulli o vuoti, 22023. Il webhook non ha contesto di negozio. Due chiamate
-- simultanee per lo stesso id: la seconda aspetta l'indice unico, non inserisce, e la lettura successiva (istantanea
-- nuova) vede la riga della prima. Scrittura di servizio esente dal registro (08 OPS-020, src/config/audit-exempt.ts).
-- SECURITY DEFINER di app_owner, search_path fisso, eseguibile solo da app_user (U).
CREATE FUNCTION public.stripe_event_record(p_id text, p_type text, p_customer text)
  RETURNS boolean
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    BEGIN
      IF p_id IS NULL OR p_id = '' OR p_type IS NULL OR p_type = '' THEN
        RAISE EXCEPTION 'stripe_event_record: mancano l''id o il tipo dell''evento' USING ERRCODE = '22023';
      END IF;
      INSERT INTO public.stripe_events (id, type, customer_id)
      VALUES (p_id, p_type, NULLIF(p_customer, ''))
      ON CONFLICT (id) DO NOTHING;
      RETURN EXISTS (SELECT 1 FROM public.stripe_events AS e WHERE e.id = p_id AND e.processed_at IS NULL);
    END;
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.stripe_event_record(text, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.stripe_event_record(text, text, text) TO app_user;
