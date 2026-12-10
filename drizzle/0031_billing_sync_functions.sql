-- Funzioni di piattaforma della sincronizzazione con Stripe (05 §Lavoro `billing.sync` e §Lavori periodici, BIL-006,
-- BIL-007, BIL-008, BIL-009, BIL-014, BIL-018; 02 §Funzioni di piattaforma, NEG-006; 00 R-DATI-5 e §6; BIL-T05, nota
-- «Funzioni» del piano). Tutte SECURITY DEFINER di app_owner, con search_path fisso e nomi qualificati, REVOKE da
-- PUBLIC ed EXECUTE solo ad app_worker (W): le chiama il worker, nei lavori billing.sync e billing.events.retry. Le
-- scritture sono di servizio, esenti dal registro (08 OPS-020, src/config/audit-exempt.ts): il cambio di stato del
-- negozio lo registra billing.sync con billing_state_changed nella stessa transazione. Messaggi d'errore senza valori.

-- billing_apply_state: applica l'esito di computeBillingState (05 §`computeBillingState`) al negozio del contesto.
-- Contesto diverso o assente: insufficient_privilege (42501). Stato fuori dai sei di shops, negozio o riga di
-- subscriptions assenti: invalid_parameter_value (22023). Blocca prima shops (FOR NO KEY UPDATE, come le funzioni di
-- BIL-T02: le chiavi non cambiano) e poi subscriptions (FOR UPDATE), lo stesso ordine delle altre funzioni. Aggiorna la
-- riga di subscriptions: last_paid_at e last_payment_failed_at con GREATEST sui valori salvati (BIL-007: un valore più
-- vecchio non sostituisce mai uno più recente; GREATEST ignora i nulli), open_checkout_session_id solo se la chiave c'è,
-- synced_at = now(). Su un negozio closed si ferma qui: lo riapre solo admin_reopen_shop (05, effetti di transizione).
-- Altrimenti scrive lo stato (status_changed_at solo se cambia) e le chiavi di p_transition: una data la imposta, null
-- la azzera, una chiave assente la lascia.
CREATE FUNCTION public.billing_apply_state(p_shop_id uuid, p_subscription jsonb, p_state text, p_transition jsonb)
  RETURNS void
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    DECLARE
      v_status text;
      v_sub jsonb := COALESCE(p_subscription, '{}'::jsonb);
      v_tr jsonb := COALESCE(p_transition, '{}'::jsonb);
    BEGIN
      IF public.app_shop_id() IS NULL OR p_shop_id IS DISTINCT FROM public.app_shop_id() THEN
        RAISE EXCEPTION 'billing_apply_state: il negozio non è quello del contesto' USING ERRCODE = '42501';
      END IF;
      IF p_state IS NULL
         OR p_state NOT IN ('trial', 'active', 'payment_processing', 'payment_failed', 'suspended', 'closed') THEN
        RAISE EXCEPTION 'billing_apply_state: stato sconosciuto' USING ERRCODE = '22023';
      END IF;
      IF jsonb_typeof(v_sub) <> 'object' OR jsonb_typeof(v_tr) <> 'object' THEN
        RAISE EXCEPTION 'billing_apply_state: ingressi non validi' USING ERRCODE = '22023';
      END IF;
      SELECT s.status INTO v_status FROM public.shops AS s WHERE s.id = p_shop_id FOR NO KEY UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'billing_apply_state: negozio inesistente' USING ERRCODE = '22023';
      END IF;
      PERFORM 1 FROM public.subscriptions AS sub WHERE sub.shop_id = p_shop_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'billing_apply_state: il negozio non ha un cliente Stripe' USING ERRCODE = '22023';
      END IF;

      UPDATE public.subscriptions AS sub
         SET stripe_subscription_id = v_sub ->> 'stripe_subscription_id',
             stripe_status = v_sub ->> 'stripe_status',
             plan_code = v_sub ->> 'plan_code',
             current_period_end = (v_sub ->> 'current_period_end')::timestamptz,
             cancel_at_period_end = COALESCE((v_sub ->> 'cancel_at_period_end')::boolean, false),
             last_paid_at = GREATEST(sub.last_paid_at, (v_sub ->> 'last_paid_at')::timestamptz),
             last_payment_failed_at = GREATEST(sub.last_payment_failed_at,
                                               (v_sub ->> 'last_payment_failed_at')::timestamptz),
             latest_payment_processing = COALESCE((v_sub ->> 'latest_payment_processing')::boolean, false),
             open_checkout_session_id = CASE WHEN v_sub ? 'open_checkout_session_id'
                                             THEN v_sub ->> 'open_checkout_session_id'
                                             ELSE sub.open_checkout_session_id END,
             synced_at = now()
       WHERE sub.shop_id = p_shop_id;

      IF v_status = 'closed' THEN
        RETURN;
      END IF;

      UPDATE public.shops AS s
         SET status = p_state,
             status_changed_at = CASE WHEN s.status IS DISTINCT FROM p_state THEN now() ELSE s.status_changed_at END,
             grace_started_at = CASE WHEN v_tr ? 'grace_started_at'
                                     THEN (v_tr ->> 'grace_started_at')::timestamptz ELSE s.grace_started_at END,
             suspended_at = CASE WHEN v_tr ? 'suspended_at'
                                 THEN (v_tr ->> 'suspended_at')::timestamptz ELSE s.suspended_at END,
             closed_at = CASE WHEN v_tr ? 'closed_at'
                              THEN (v_tr ->> 'closed_at')::timestamptz ELSE s.closed_at END,
             failure_reminder_sent_at = CASE WHEN v_tr ? 'failure_reminder_sent_at'
                                             THEN (v_tr ->> 'failure_reminder_sent_at')::timestamptz
                                             ELSE s.failure_reminder_sent_at END
       WHERE s.id = p_shop_id;
    END;
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.billing_apply_state(uuid, jsonb, text, jsonb) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.billing_apply_state(uuid, jsonb, text, jsonb) TO app_worker;
--> statement-breakpoint

-- billing_sync_modules: allinea le righe plan/purchase di shop_modules del negozio del contesto alle voci
-- dell'abbonamento Stripe (BIL-009, 04 MOD-009). p_items è l'elenco già espanso delle righe attese,
-- [{ module_code, source, item_id }], con source plan o purchase: le voci si riconoscono dal prodotto del prezzo
-- nel worker (BIL-001), qui arrivano i codici dei moduli. Contesto diverso o assente: 42501. Un elemento non valido:
-- 22023, nessuna modifica. Le righe plan/purchase aperte (ends_at nullo o futuro) senza un elemento uguale
-- (module_code, source, item_id) ricevono ends_at = now(); gli elementi senza una riga aperta uguale si inseriscono con
-- starts_at = now() e created_by = 'system:stripe'. Un codice che non è nel catalogo fa fallire l'inserimento (chiave
-- esterna verso modules), e la transazione si annulla per intero. Le righe trial e gift non si toccano.
CREATE FUNCTION public.billing_sync_modules(p_shop_id uuid, p_items jsonb)
  RETURNS void
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    BEGIN
      IF public.app_shop_id() IS NULL OR p_shop_id IS DISTINCT FROM public.app_shop_id() THEN
        RAISE EXCEPTION 'billing_sync_modules: il negozio non è quello del contesto' USING ERRCODE = '42501';
      END IF;
      IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
        RAISE EXCEPTION 'billing_sync_modules: elenco delle voci non valido' USING ERRCODE = '22023';
      END IF;
      IF EXISTS (
        SELECT 1
          FROM jsonb_array_elements(p_items) AS e(item)
         WHERE jsonb_typeof(e.item) <> 'object'
            OR COALESCE(e.item ->> 'module_code', '') = ''
            OR COALESCE(e.item ->> 'item_id', '') = ''
            OR COALESCE(e.item ->> 'source', '') NOT IN ('plan', 'purchase')
      ) THEN
        RAISE EXCEPTION 'billing_sync_modules: voce non valida' USING ERRCODE = '22023';
      END IF;

      UPDATE public.shop_modules AS m
         SET ends_at = now()
       WHERE m.shop_id = p_shop_id
         AND m.source IN ('plan', 'purchase')
         AND (m.ends_at IS NULL OR m.ends_at > now())
         AND NOT EXISTS (
           SELECT 1
             FROM jsonb_array_elements(p_items) AS e(item)
            WHERE e.item ->> 'module_code' = m.module_code
              AND e.item ->> 'source' = m.source
              AND e.item ->> 'item_id' = m.stripe_subscription_item_id
         );

      INSERT INTO public.shop_modules (shop_id, module_code, source, stripe_subscription_item_id, starts_at, created_by)
      SELECT DISTINCT p_shop_id, e.item ->> 'module_code', e.item ->> 'source', e.item ->> 'item_id', now(),
             'system:stripe'
        FROM jsonb_array_elements(p_items) AS e(item)
       WHERE NOT EXISTS (
         SELECT 1
           FROM public.shop_modules AS m
          WHERE m.shop_id = p_shop_id
            AND m.module_code = e.item ->> 'module_code'
            AND m.source = e.item ->> 'source'
            AND m.stripe_subscription_item_id = e.item ->> 'item_id'
            AND (m.ends_at IS NULL OR m.ends_at > now())
       );
    END;
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.billing_sync_modules(uuid, jsonb) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.billing_sync_modules(uuid, jsonb) TO app_worker;
--> statement-breakpoint

-- stripe_events_pending: gli eventi non elaborati del cliente, con attempts < 10 (un evento esaurito non blocca gli
-- altri), con gli id stabili e i campi già ricavati (servono a rielaborare per id gli eventi in attesa, 05 passo 0) ed
-- error (serve ad avvisare una sola volta). In ordine di created_at_stripe, nulli per ultimi, poi received_at e id.
CREATE FUNCTION public.stripe_events_pending(p_customer text)
  RETURNS TABLE (
    id text,
    type text,
    attempts integer,
    error text,
    invoice_id text,
    charge_id text,
    refund_id text,
    created_at_stripe timestamptz,
    paid_at timestamptz,
    failed_at timestamptz,
    dispute_id text,
    amount_cents integer
  )
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT e.id, e.type, e.attempts, e.error, e.invoice_id, e.charge_id, e.refund_id, e.created_at_stripe, e.paid_at,
           e.failed_at, e.dispute_id, e.amount_cents
      FROM public.stripe_events AS e
     WHERE e.customer_id = p_customer
       AND e.processed_at IS NULL
       AND e.attempts < 10
     ORDER BY e.created_at_stripe NULLS LAST, e.received_at, e.id
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.stripe_events_pending(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.stripe_events_pending(text) TO app_worker;
--> statement-breakpoint

-- stripe_events_mark: l'unica via di scrittura dei campi ricavati dal worker. p_updates ha una chiave per id evento;
-- un id assente si salta. I campi ricavati si scrivono con COALESCE(nuovo, salvato): un nullo non cancella un valore
-- salvato (gli eventi lasciati in attesa conservano gli id stabili). processed: true segna processed_at (se non c'era
-- già); error si scrive com'è, anche null; attempts + 1 con un errore, tranne multiple_subscriptions e
-- invoice_not_issued con processed falso (eventi in attesa, che non consumano tentativi; 05 passi 2 e 6).
CREATE FUNCTION public.stripe_events_mark(p_updates jsonb)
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
                 WHEN v_error IN ('multiple_subscriptions', 'invoice_not_issued') AND NOT v_processed THEN 0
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
--> statement-breakpoint

-- stripe_events_pending_customers: una riga per cliente con eventi non elaborati, attempts < 10 e received_at più
-- vecchio di p_older_than, con gli id; gli eventi senza cliente stanno nella riga con customer_id nullo, con la stessa
-- attesa (nota del piano di BIL-T05: il controllo non tocca gli eventi appena registrati). Per billing.events.retry.
CREATE FUNCTION public.stripe_events_pending_customers(p_older_than interval)
  RETURNS TABLE (customer_id text, event_ids text[])
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT e.customer_id, array_agg(e.id ORDER BY e.received_at, e.id)
      FROM public.stripe_events AS e
     WHERE e.processed_at IS NULL
       AND e.attempts < 10
       AND e.received_at < now() - p_older_than
     GROUP BY e.customer_id
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.stripe_events_pending_customers(interval) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.stripe_events_pending_customers(interval) TO app_worker;
--> statement-breakpoint

-- stripe_events_set_customer: completa il cliente di un evento il cui oggetto non lo porta (charge.dispute.*,
-- charge.refunded, refund.*), ricavato dal worker dalla charge riletta (05 «Eventi senza cliente»). Argomenti nulli o
-- vuoti: 22023. Evento assente o già elaborato, o con lo stesso cliente: nulla. Evento con un altro cliente: 22023.
CREATE FUNCTION public.stripe_events_set_customer(p_id text, p_customer text)
  RETURNS void
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    DECLARE
      v_customer text;
      v_processed timestamptz;
    BEGIN
      IF COALESCE(p_id, '') = '' OR COALESCE(p_customer, '') = '' THEN
        RAISE EXCEPTION 'stripe_events_set_customer: argomenti mancanti' USING ERRCODE = '22023';
      END IF;
      SELECT e.customer_id, e.processed_at INTO v_customer, v_processed
        FROM public.stripe_events AS e
       WHERE e.id = p_id
         FOR UPDATE;
      IF NOT FOUND OR v_processed IS NOT NULL THEN
        RETURN;
      END IF;
      IF v_customer IS NULL THEN
        UPDATE public.stripe_events AS e SET customer_id = p_customer WHERE e.id = p_id;
      ELSIF v_customer <> p_customer THEN
        RAISE EXCEPTION 'stripe_events_set_customer: l''evento ha già un altro cliente' USING ERRCODE = '22023';
      END IF;
    END;
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.stripe_events_set_customer(text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.stripe_events_set_customer(text, text) TO app_worker;
--> statement-breakpoint

-- stripe_events_exhausted: gli eventi non elaborati con attempts >= 10 non ancora segnalati, segnati in modo atomico
-- (alerted_at = now(), UPDATE … RETURNING): ognuno arriva una volta sola all'avviso di billing.events.retry.
CREATE FUNCTION public.stripe_events_exhausted()
  RETURNS TABLE (id text, customer_id text, attempts integer, error text)
  LANGUAGE sql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    UPDATE public.stripe_events AS e
       SET alerted_at = now()
     WHERE e.processed_at IS NULL
       AND e.attempts >= 10
       AND e.alerted_at IS NULL
    RETURNING e.id, e.customer_id, e.attempts, e.error
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.stripe_events_exhausted() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.stripe_events_exhausted() TO app_worker;
--> statement-breakpoint

-- stripe_disputes_with_failure: i dispute_id dell'elenco che hanno già un evento con failed_at, cioè una creazione di
-- contestazione vera registrata (05 BIL-018; decisione 2 del piano di BIL-T05): serve all'avviso unico per
-- contestazione e a riconoscere un charge.dispute.closed lost senza creazione.
CREATE FUNCTION public.stripe_disputes_with_failure(p_dispute_ids text[])
  RETURNS SETOF text
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT DISTINCT e.dispute_id
      FROM public.stripe_events AS e
     WHERE e.dispute_id = ANY (p_dispute_ids)
       AND e.failed_at IS NOT NULL
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.stripe_disputes_with_failure(text[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.stripe_disputes_with_failure(text[]) TO app_worker;
