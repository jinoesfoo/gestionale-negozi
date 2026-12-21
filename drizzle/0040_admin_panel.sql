-- Funzioni di piattaforma del pannello amministratore e della chiusura dei negozi in prova inattivi (07 ADM-004,
-- ADM-005, ADM-006, ADM-010, ADM-012, ADM-013 e ADM-014; 04 MOD-002, MOD-006, MOD-007 e MOD-009; 02 §Funzioni di
-- piattaforma, righe 145-149 e 155-157, NEG-006; 08 OPS-020; 00 R-DATI-5; note del piano di ADM-T03 (2), (3) e (4) e
-- della fase test (a), (c), (j) e (k), 17/12/2026). Nessuna tabella nuova. Tutte SECURITY DEFINER di app_owner
-- (BYPASSRLS), con search_path fisso e nomi qualificati, REVOKE da PUBLIC ed EXECUTE solo ai ruoli della colonna "Ruoli"
-- di 02: le sette admin_* ad app_user (U), shops_close_inactive_trials ad app_worker (W). I messaggi d'errore portano
-- solo nomi, mai i valori ricevuti (00 §4.2); i codici sono quelli della nota (j): 42501 senza amministratore o con il
-- contesto sbagliato, P0002 negozio sconosciuto o niente da togliere, 55000 stato che non permette l'azione, 22023
-- valore non valido, 23P01 modulo già attivo, 23505 (dall'indice shop_modules_one_trial) seconda prova.
--
-- Le scritture admin_* si chiamano dentro withShop({ shopId, userId: adminId, actor: 'admin' }): app_shop_id() deve
-- essere p_shop_id e app_user_id() un amministratore attivo (is_platform_admin, solo contro gli errori di logica:
-- R-DATI-5). Prendono per prima la riga di shops (FOR NO KEY UPDATE, lo stesso ordine di billing_state_for_update e di
-- billing_apply_state) e scrivono da sé, nella stessa transazione, la riga di registro del negozio con actor_type
-- 'admin' e actor_user_id l'amministratore, senza IP né user agent, che la funzione non riceve. Le letture admin_* si
-- chiamano dentro withUser(adminId): 42501 senza amministratore o con un contesto di negozio.

-- admin_grant_module: dà un modulo in prova (trial) o in omaggio (gift) al negozio del contesto (MOD-007, ADM-005). Nel
-- negozio bloccato: sconosciuto → P0002; closed → 55000. Poi i valori: origine diversa da trial e gift, modulo assente
-- da modules, ritirato o non vendibile, prova senza fine o con la fine non futura, omaggio con una fine non futura →
-- 22023. Una riga attiva dello stesso modulo, di qualunque origine (starts_at ≤ now() e ends_at nullo o futuro, MOD-002)
-- → 23P01: un modulo già attivo non si prova né si regala. La riga nuova ha starts_at = now() e created_by
-- l'amministratore; una seconda prova dello stesso modulo, anche finita o revocata, fallisce con 23505 sull'indice
-- shop_modules_one_trial. Registro: module_granted (object_type shop_module, object_id l'id della riga, after con
-- modulo, origine e date).
CREATE FUNCTION public.admin_grant_module(p_shop_id uuid, p_module text, p_source text, p_ends_at timestamptz)
  RETURNS void
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_status text;
    v_id uuid;
  BEGIN
    IF public.app_shop_id() IS NULL OR p_shop_id IS DISTINCT FROM public.app_shop_id()
       OR NOT coalesce(public.is_platform_admin(public.app_user_id()), false) THEN
      RAISE EXCEPTION 'admin_grant_module: serve un amministratore della piattaforma nel contesto del negozio'
        USING ERRCODE = '42501';
    END IF;
    SELECT s.status INTO v_status FROM public.shops AS s WHERE s.id = p_shop_id FOR NO KEY UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'admin_grant_module: negozio inesistente' USING ERRCODE = 'P0002';
    END IF;
    IF v_status = 'closed' THEN
      RAISE EXCEPTION 'admin_grant_module: il negozio è chiuso' USING ERRCODE = '55000';
    END IF;
    IF p_source IS NULL OR p_source NOT IN ('trial', 'gift') THEN
      RAISE EXCEPTION 'admin_grant_module: origine non valida'
        USING ERRCODE = '22023', DETAIL = 'Dal pannello si danno solo le origini trial e gift.';
    END IF;
    PERFORM 1 FROM public.modules AS m WHERE m.code = p_module AND m.sellable AND NOT m.retired;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'admin_grant_module: modulo sconosciuto, ritirato o non vendibile' USING ERRCODE = '22023';
    END IF;
    IF p_source = 'trial' AND (p_ends_at IS NULL OR p_ends_at <= now()) THEN
      RAISE EXCEPTION 'admin_grant_module: la prova deve finire nel futuro' USING ERRCODE = '22023';
    END IF;
    IF p_source = 'gift' AND p_ends_at IS NOT NULL AND p_ends_at <= now() THEN
      RAISE EXCEPTION 'admin_grant_module: la fine dell''omaggio deve essere nel futuro' USING ERRCODE = '22023';
    END IF;
    PERFORM 1
       FROM public.shop_modules AS m
      WHERE m.shop_id = p_shop_id
        AND m.module_code = p_module
        AND m.starts_at <= now()
        AND (m.ends_at IS NULL OR m.ends_at > now());
    IF FOUND THEN
      RAISE EXCEPTION 'admin_grant_module: il modulo è già attivo nel negozio' USING ERRCODE = '23P01';
    END IF;
    INSERT INTO public.shop_modules AS m (shop_id, module_code, source, starts_at, ends_at, created_by)
    VALUES (p_shop_id, p_module, p_source, now(), p_ends_at, public.app_user_id())
    RETURNING m.id INTO v_id;
    INSERT INTO public.audit_log (shop_id, actor_type, actor_user_id, action, object_type, object_id, after)
    VALUES (p_shop_id, 'admin', public.app_user_id(), 'module_granted', 'shop_module', v_id::text,
            jsonb_build_object('module', p_module, 'source', p_source, 'startsAt', now(), 'endsAt', p_ends_at));
  END
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.admin_grant_module(uuid, text, text, timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.admin_grant_module(uuid, text, text, timestamptz) TO app_user;
--> statement-breakpoint

-- admin_revoke_module: toglie il modulo dato in prova o in omaggio (MOD-005, ADM-005): ends_at = now() sulle righe
-- trial e gift attive del modulo (starts_at ≤ now() e ends_at nullo o futuro), senza mai cancellarle, così la regola di
-- una sola prova resta valida (MOD-007). Le righe plan e purchase e quelle già finite non cambiano. Negozio sconosciuto
-- o nessuna riga da togliere → P0002 (l'app distingue i due casi leggendo prima il negozio, nota (j)). Registro: una
-- riga module_revoked per riga tolta (object_type shop_module, object_id l'id della riga, before e after con modulo,
-- origine e date).
CREATE FUNCTION public.admin_revoke_module(p_shop_id uuid, p_module text)
  RETURNS void
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_count int;
  BEGIN
    IF public.app_shop_id() IS NULL OR p_shop_id IS DISTINCT FROM public.app_shop_id()
       OR NOT coalesce(public.is_platform_admin(public.app_user_id()), false) THEN
      RAISE EXCEPTION 'admin_revoke_module: serve un amministratore della piattaforma nel contesto del negozio'
        USING ERRCODE = '42501';
    END IF;
    PERFORM 1 FROM public.shops AS s WHERE s.id = p_shop_id FOR NO KEY UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'admin_revoke_module: negozio inesistente' USING ERRCODE = 'P0002';
    END IF;
    WITH target AS (
      SELECT m.id, m.source, m.starts_at, m.ends_at
        FROM public.shop_modules AS m
       WHERE m.shop_id = p_shop_id
         AND m.module_code = p_module
         AND m.source IN ('trial', 'gift')
         AND m.starts_at <= now()
         AND (m.ends_at IS NULL OR m.ends_at > now())
         FOR UPDATE
    ), revoked AS (
      UPDATE public.shop_modules AS m
         SET ends_at = now()
        FROM target AS t
       WHERE m.id = t.id
      RETURNING m.id, t.source, t.starts_at, t.ends_at AS previous_ends_at, m.ends_at AS new_ends_at
    )
    INSERT INTO public.audit_log (shop_id, actor_type, actor_user_id, action, object_type, object_id, before, after)
    SELECT p_shop_id, 'admin', public.app_user_id(), 'module_revoked', 'shop_module', r.id::text,
           jsonb_build_object('module', p_module, 'source', r.source, 'startsAt', r.starts_at,
                              'endsAt', r.previous_ends_at),
           jsonb_build_object('module', p_module, 'source', r.source, 'startsAt', r.starts_at, 'endsAt', r.new_ends_at)
      FROM revoked AS r
     ORDER BY r.id;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count = 0 THEN
      RAISE EXCEPTION 'admin_revoke_module: nessuna prova o omaggio attivo del modulo' USING ERRCODE = 'P0002';
    END IF;
  END
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.admin_revoke_module(uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.admin_revoke_module(uuid, text) TO app_user;
--> statement-breakpoint

-- admin_close_shop: porta a closed il negozio del contesto, qualunque sia subscriptions.stripe_status (ADM-012): non
-- tocca Stripe, che il pannello ha già sistemato prima (sessione di Checkout, annullamento), e billing_apply_state non
-- cambia mai un negozio closed. Motivo con meno di 10 caratteri dopo btrim → 22023; negozio sconosciuto → P0002; già
-- closed → 55000. Imposta closed_at e status_changed_at; le altre colonne restano (le azzera la riapertura). Registro:
-- shop_closed_by_admin (object_type shop, after con lo stato e il motivo senza spazi ai lati).
CREATE FUNCTION public.admin_close_shop(p_shop_id uuid, p_reason text)
  RETURNS void
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_reason text := btrim(p_reason);
    v_status text;
  BEGIN
    IF public.app_shop_id() IS NULL OR p_shop_id IS DISTINCT FROM public.app_shop_id()
       OR NOT coalesce(public.is_platform_admin(public.app_user_id()), false) THEN
      RAISE EXCEPTION 'admin_close_shop: serve un amministratore della piattaforma nel contesto del negozio'
        USING ERRCODE = '42501';
    END IF;
    IF v_reason IS NULL OR char_length(v_reason) < 10 THEN
      RAISE EXCEPTION 'admin_close_shop: il motivo deve avere almeno 10 caratteri' USING ERRCODE = '22023';
    END IF;
    SELECT s.status INTO v_status FROM public.shops AS s WHERE s.id = p_shop_id FOR NO KEY UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'admin_close_shop: negozio inesistente' USING ERRCODE = 'P0002';
    END IF;
    IF v_status = 'closed' THEN
      RAISE EXCEPTION 'admin_close_shop: il negozio è già chiuso' USING ERRCODE = '55000';
    END IF;
    UPDATE public.shops AS s
       SET status = 'closed', closed_at = now(), status_changed_at = now()
     WHERE s.id = p_shop_id;
    INSERT INTO public.audit_log (shop_id, actor_type, actor_user_id, action, object_type, object_id, before, after)
    VALUES (p_shop_id, 'admin', public.app_user_id(), 'shop_closed_by_admin', 'shop', p_shop_id::text,
            jsonb_build_object('status', v_status),
            jsonb_build_object('status', 'closed', 'reason', v_reason));
  END
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.admin_close_shop(uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.admin_close_shop(uuid, text) TO app_user;
--> statement-breakpoint

-- admin_reopen_shop: riporta a trial il negozio closed del contesto (ADM-012), solo se closed_at è dentro i giorni di
-- conservazione (closedRetentionDays di platform_config, complemento della regola di purge_shop: closed_at ≥ now() −
-- conservazione, nota di BIL-T09) e purge_requested_at è nullo. Negozio sconosciuto → P0002; non closed, oltre la
-- conservazione o con purge_requested_at → 55000; closedRetentionDays mancante o minore di 1 → 22023. Azzera closed_at,
-- grace_started_at, suspended_at, failure_reminder_sent_at, trial_inactivity_warned_at e purge_notice_sent_at, e scrive
-- status_changed_at e reopened_at con now(): è l'unica funzione che scrive reopened_at, che conta come ultima attività
-- per shops_close_inactive_trials e che billing.sync confronta con ended_at dell'abbonamento (05, riga 2b). Non tocca
-- subscriptions né shop_modules. Registro: shop_reopened (object_type shop, before con lo stato e closed_at, after con
-- lo stato).
CREATE FUNCTION public.admin_reopen_shop(p_shop_id uuid)
  RETURNS void
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_shop record;
    v_retention int;
  BEGIN
    IF public.app_shop_id() IS NULL OR p_shop_id IS DISTINCT FROM public.app_shop_id()
       OR NOT coalesce(public.is_platform_admin(public.app_user_id()), false) THEN
      RAISE EXCEPTION 'admin_reopen_shop: serve un amministratore della piattaforma nel contesto del negozio'
        USING ERRCODE = '42501';
    END IF;
    SELECT s.status, s.closed_at, s.purge_requested_at
      INTO v_shop
      FROM public.shops AS s
     WHERE s.id = p_shop_id
       FOR NO KEY UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'admin_reopen_shop: negozio inesistente' USING ERRCODE = 'P0002';
    END IF;
    SELECT (c.value #>> '{}')::int INTO v_retention
      FROM public.platform_config AS c
     WHERE c.key = 'closedRetentionDays';
    IF v_retention IS NULL OR v_retention < 1 THEN
      RAISE EXCEPTION 'admin_reopen_shop: closedRetentionDays di platform_config mancante o non valido'
        USING ERRCODE = '22023';
    END IF;
    IF NOT coalesce(
         v_shop.status = 'closed'
         AND v_shop.closed_at >= now() - make_interval(days => v_retention)
         AND v_shop.purge_requested_at IS NULL,
         false) THEN
      RAISE EXCEPTION 'admin_reopen_shop: il negozio non è riapribile'
        USING ERRCODE = '55000',
              DETAIL = 'Si riapre solo un negozio closed entro i giorni di conservazione e senza purge_requested_at.';
    END IF;
    UPDATE public.shops AS s
       SET status = 'trial',
           closed_at = NULL,
           status_changed_at = now(),
           reopened_at = now(),
           grace_started_at = NULL,
           suspended_at = NULL,
           failure_reminder_sent_at = NULL,
           trial_inactivity_warned_at = NULL,
           purge_notice_sent_at = NULL
     WHERE s.id = p_shop_id;
    INSERT INTO public.audit_log (shop_id, actor_type, actor_user_id, action, object_type, object_id, before, after)
    VALUES (p_shop_id, 'admin', public.app_user_id(), 'shop_reopened', 'shop', p_shop_id::text,
            jsonb_build_object('status', v_shop.status, 'closedAt', v_shop.closed_at),
            jsonb_build_object('status', 'trial'));
  END
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.admin_reopen_shop(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.admin_reopen_shop(uuid) TO app_user;
--> statement-breakpoint

-- shops_close_inactive_trials: i negozi in prova inattivi (ADM-013; lavoro shops.closeInactiveTrials). Considera i
-- negozi trial, compresi gli is_test tranne quelli con purge_requested_at (02, regola generale), senza abbonamento in
-- corso: nessuna riga di subscriptions, oppure stripe_subscription_id nullo (Checkout abbandonato), oppure stripe_status
-- canceled o incomplete_expired; con un altro stato, anche nullo o incomplete, il negozio non si tocca. L'ultima attività
-- è GREATEST(created_at, last_activity_at, reopened_at); non si leggono le sessioni. In tre passi, nella transazione di
-- chi chiama:
-- 1. azzera trial_inactivity_warned_at dove l'ultima attività è più recente dell'avviso (un accesso o una riapertura
--    dopo l'avviso): scrittura di servizio esente dal registro (08 OPS-020, src/config/audit-exempt.ts); la riga
--    dell'avviso già scritta resta;
-- 2. chiude (closed, closed_at e status_changed_at = now()) i negozi con l'ultima attività più vecchia di p_days giorni
--    e l'avviso di almeno 7 giorni fa, con la riga di registro shop_closed_inactive, e li restituisce con action
--    'closed';
-- 3. prenota l'avviso (trial_inactivity_warned_at = now()) dei negozi non ancora avvisati con l'ultima attività più
--    vecchia di p_days − 7 giorni, con la riga di registro shop_inactivity_warned, e li restituisce con action 'warn'.
--    La prenotazione è atomica (UPDATE … WHERE trial_inactivity_warned_at IS NULL … RETURNING): con due chiamate
--    simultanee la seconda aspetta il blocco della riga e poi non la prende più (READ COMMITTED).
-- Le righe di registro sono del negozio, con actor_type 'system' e senza utente: la funzione è SECURITY DEFINER e il
-- worker non apre un contesto per ogni negozio. Un negozio avvisato in questa chiamata non è mai anche chiuso. p_days
-- nullo o minore di 30 → 22023. Il tempo è now() del database (00 §5). W.
CREATE FUNCTION public.shops_close_inactive_trials(p_days int)
  RETURNS TABLE (shop_id uuid, action text)
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  #variable_conflict use_column
  BEGIN
    IF p_days IS NULL OR p_days < 30 THEN
      RAISE EXCEPTION 'shops_close_inactive_trials: p_days deve essere almeno 30' USING ERRCODE = '22023';
    END IF;

    -- 1. Attività dopo l'avviso: l'avviso si azzera.
    UPDATE public.shops AS s
       SET trial_inactivity_warned_at = NULL
     WHERE s.status = 'trial'
       AND s.trial_inactivity_warned_at IS NOT NULL
       AND GREATEST(s.created_at, s.last_activity_at, s.reopened_at) > s.trial_inactivity_warned_at
       AND NOT (s.is_test AND s.purge_requested_at IS NOT NULL)
       AND NOT EXISTS (
             SELECT 1
               FROM public.subscriptions AS sub
              WHERE sub.shop_id = s.id
                AND sub.stripe_subscription_id IS NOT NULL
                AND sub.stripe_status IS DISTINCT FROM 'canceled'
                AND sub.stripe_status IS DISTINCT FROM 'incomplete_expired');

    -- 2. Le chiusure.
    RETURN QUERY
      WITH closed AS (
        UPDATE public.shops AS s
           SET status = 'closed', closed_at = now(), status_changed_at = now()
         WHERE s.status = 'trial'
           AND s.trial_inactivity_warned_at IS NOT NULL
           AND s.trial_inactivity_warned_at <= now() - interval '7 days'
           AND GREATEST(s.created_at, s.last_activity_at, s.reopened_at) < now() - make_interval(days => p_days)
           AND NOT (s.is_test AND s.purge_requested_at IS NOT NULL)
           AND NOT EXISTS (
                 SELECT 1
                   FROM public.subscriptions AS sub
                  WHERE sub.shop_id = s.id
                    AND sub.stripe_subscription_id IS NOT NULL
                    AND sub.stripe_status IS DISTINCT FROM 'canceled'
                    AND sub.stripe_status IS DISTINCT FROM 'incomplete_expired')
        RETURNING s.id, GREATEST(s.created_at, s.last_activity_at, s.reopened_at) AS last_activity
      ), logged AS (
        INSERT INTO public.audit_log (shop_id, actor_type, actor_user_id, action, object_type, object_id, before, after)
        SELECT c.id, 'system', NULL, 'shop_closed_inactive', 'shop', c.id::text,
               jsonb_build_object('status', 'trial'),
               jsonb_build_object('status', 'closed', 'lastActivityAt', c.last_activity)
          FROM closed AS c
         ORDER BY c.id
      )
      SELECT c.id, 'closed'::text FROM closed AS c ORDER BY c.id;

    -- 3. Gli avvisi.
    RETURN QUERY
      WITH warned AS (
        UPDATE public.shops AS s
           SET trial_inactivity_warned_at = now()
         WHERE s.status = 'trial'
           AND s.trial_inactivity_warned_at IS NULL
           AND GREATEST(s.created_at, s.last_activity_at, s.reopened_at) < now() - make_interval(days => p_days - 7)
           AND NOT (s.is_test AND s.purge_requested_at IS NOT NULL)
           AND NOT EXISTS (
                 SELECT 1
                   FROM public.subscriptions AS sub
                  WHERE sub.shop_id = s.id
                    AND sub.stripe_subscription_id IS NOT NULL
                    AND sub.stripe_status IS DISTINCT FROM 'canceled'
                    AND sub.stripe_status IS DISTINCT FROM 'incomplete_expired')
        RETURNING s.id, GREATEST(s.created_at, s.last_activity_at, s.reopened_at) AS last_activity
      ), logged AS (
        INSERT INTO public.audit_log (shop_id, actor_type, actor_user_id, action, object_type, object_id, after)
        SELECT w.id, 'system', NULL, 'shop_inactivity_warned', 'shop', w.id::text,
               jsonb_build_object('lastActivityAt', w.last_activity)
          FROM warned AS w
         ORDER BY w.id
      )
      SELECT w.id, 'warn'::text FROM warned AS w ORDER BY w.id;
  END
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.shops_close_inactive_trials(int) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.shops_close_inactive_trials(int) TO app_worker;
--> statement-breakpoint

-- admin_list_shops: l'elenco dei negozi del pannello (ADM-004), dal più recente (created_at, poi id). Ricerca senza
-- distinzione di maiuscole, come testo contenuto (position: «%» e «_» valgono alla lettera), su nome, sottodominio e
-- P.IVA. Per ogni negozio: plan_code dalla riga di subscriptions; active_modules, i codici dei moduli con una riga
-- iniziata e non finita di qualunque origine, nessuno per un negozio closed (MOD-002, MOD-006); last_activity_at =
-- GREATEST(created_at, last_activity_at, reopened_at), la stessa di shops_close_inactive_trials; fiscal_complete con la
-- regola di isFiscalDataComplete (BIL-017, src/server/billing/fiscal-data.ts): ragione sociale, indirizzo con via, città,
-- CAP e provincia (stringhe del jsonb), P.IVA o codice fiscale, codice SDI o PEC, dove un campo di soli spazi vale
-- vuoto. Limite fra 1 e 200 (nullo → 50), offset negativo o nullo → 0, come admin_list_archived_invoices. U.
CREATE FUNCTION public.admin_list_shops(p_search text, p_limit int, p_offset int)
  RETURNS TABLE (
    id uuid, name text, subdomain text, vat_number text, status text, is_test boolean, plan_code text,
    active_modules text[], last_activity_at timestamptz, created_at timestamptz, closed_at timestamptz,
    fiscal_complete boolean)
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_search text := lower(nullif(btrim(coalesce(p_search, '')), ''));
  BEGIN
    IF public.app_shop_id() IS NOT NULL OR NOT coalesce(public.is_platform_admin(public.app_user_id()), false) THEN
      RAISE EXCEPTION 'admin_list_shops: serve un amministratore della piattaforma, senza contesto di negozio'
        USING ERRCODE = '42501';
    END IF;
    RETURN QUERY
      SELECT s.id, s.name, s.subdomain, s.vat_number, s.status, s.is_test, sub.plan_code,
             ARRAY(
               SELECT DISTINCT m.module_code
                 FROM public.shop_modules AS m
                WHERE m.shop_id = s.id
                  AND s.status <> 'closed'
                  AND m.starts_at <= now()
                  AND (m.ends_at IS NULL OR m.ends_at > now())
                ORDER BY m.module_code),
             GREATEST(s.created_at, s.last_activity_at, s.reopened_at),
             s.created_at,
             s.closed_at,
             coalesce(
               s.legal_name ~ '[^[:space:]]'
               AND jsonb_typeof(s.address -> 'street') = 'string' AND (s.address ->> 'street') ~ '[^[:space:]]'
               AND jsonb_typeof(s.address -> 'city') = 'string' AND (s.address ->> 'city') ~ '[^[:space:]]'
               AND jsonb_typeof(s.address -> 'zip') = 'string' AND (s.address ->> 'zip') ~ '[^[:space:]]'
               AND jsonb_typeof(s.address -> 'province') = 'string' AND (s.address ->> 'province') ~ '[^[:space:]]'
               AND (coalesce(s.vat_number ~ '[^[:space:]]', false) OR coalesce(s.tax_code ~ '[^[:space:]]', false))
               AND (coalesce(s.sdi_code ~ '[^[:space:]]', false) OR coalesce(s.pec ~ '[^[:space:]]', false)),
               false)
        FROM public.shops AS s
        LEFT JOIN public.subscriptions AS sub ON sub.shop_id = s.id
       WHERE v_search IS NULL
          OR position(v_search IN lower(s.name)) > 0
          OR position(v_search IN lower(s.subdomain)) > 0
          OR position(v_search IN lower(coalesce(s.vat_number, ''))) > 0
       ORDER BY s.created_at DESC, s.id DESC
       LIMIT least(greatest(coalesce(p_limit, 50), 1), 200)
      OFFSET greatest(coalesce(p_offset, 0), 0);
  END
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.admin_list_shops(text, int, int) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.admin_list_shops(text, int, int) TO app_user;
--> statement-breakpoint

-- admin_shop_summary: il dettaglio di un negozio per il pannello (ADM-004, ADM-006, ADM-012), solo metadati, come un
-- oggetto jsonb con le chiavi in camelCase; NULL per un negozio sconosciuto. Le date sono le stringhe ISO 8601 di
-- to_jsonb, la data del documento AAAA-MM-GG.
-- - shop: dati del negozio e dati fiscali, fiscalComplete (la regola di admin_list_shops), le date, lastActivityAt (la
--   GREATEST di admin_list_shops), reopenUntil = closed_at + closedRetentionDays per un negozio closed ancora
--   riapribile (la regola di admin_reopen_shop), altrimenti null; activeOwners, i titolari attivi, e hasOwnerInvite, se
--   il negozio ha un invito con ruolo owner (anche scaduto o già usato: è quello che resendOwnerInvite riprende), soli
--   conteggi senza dati personali;
-- - billing: cliente e abbonamento Stripe dalla riga di subscriptions (cancelAtPeriodEnd falso senza riga), le date di
--   pagamento, grace_started_at e suspended_at di shops; graceDaysLeft solo per un negozio payment_failed: i giorni di
--   calendario di Roma fra oggi e la fine della tolleranza (grace_started_at, o adesso se manca, più graceDays di
--   platform_config per 24 ore), mai sotto zero, come il banner del titolare (src/server/billing/notice.ts);
--   openDisputes, i dispute_id distinti degli eventi charge.dispute.* del cliente del negozio con dispute_id non nullo
--   (creazioni vere, anche da charge.dispute.updated, nota del piano di BIL-T05) senza un evento charge.dispute.closed
--   con lo stesso dispute_id;
-- - modules: tutte le righe di shop_modules, con origine, date e active (MOD-002, e nessuna per un negozio closed,
--   MOD-006), per codice e inizio;
-- - invoices: le ultime 50 righe di sdi_invoices del negozio per created_at, dalla più recente, senza righe né dati del
--   cliente.
-- closedRetentionDays o graceDays mancanti o minori di 1 → 22023. U.
CREATE FUNCTION public.admin_shop_summary(p_shop_id uuid)
  RETURNS jsonb
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_shop public.shops;
    v_sub public.subscriptions;
    v_retention int;
    v_grace_days int;
    v_owners int;
    v_owner_invite boolean;
    v_disputes int := 0;
    v_modules jsonb;
    v_invoices jsonb;
  BEGIN
    IF public.app_shop_id() IS NOT NULL OR NOT coalesce(public.is_platform_admin(public.app_user_id()), false) THEN
      RAISE EXCEPTION 'admin_shop_summary: serve un amministratore della piattaforma, senza contesto di negozio'
        USING ERRCODE = '42501';
    END IF;
    SELECT s.* INTO v_shop FROM public.shops AS s WHERE s.id = p_shop_id;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    SELECT (c.value #>> '{}')::int INTO v_retention
      FROM public.platform_config AS c
     WHERE c.key = 'closedRetentionDays';
    SELECT (c.value #>> '{}')::int INTO v_grace_days
      FROM public.platform_config AS c
     WHERE c.key = 'graceDays';
    IF v_retention IS NULL OR v_retention < 1 OR v_grace_days IS NULL OR v_grace_days < 1 THEN
      RAISE EXCEPTION 'admin_shop_summary: closedRetentionDays o graceDays di platform_config mancanti o non validi'
        USING ERRCODE = '22023';
    END IF;
    SELECT sub.* INTO v_sub FROM public.subscriptions AS sub WHERE sub.shop_id = p_shop_id;

    SELECT count(*)::int INTO v_owners
      FROM public.memberships AS m
     WHERE m.shop_id = p_shop_id AND m.role = 'owner' AND m.active;
    v_owner_invite := EXISTS (
      SELECT 1 FROM public.invitations AS i WHERE i.shop_id = p_shop_id AND i.role = 'owner'
    );

    IF v_sub.stripe_customer_id IS NOT NULL THEN
      SELECT count(DISTINCT e.dispute_id)::int INTO v_disputes
        FROM public.stripe_events AS e
       WHERE e.customer_id = v_sub.stripe_customer_id
         AND e.type LIKE 'charge.dispute.%'
         AND e.dispute_id IS NOT NULL
         AND NOT EXISTS (
               SELECT 1
                 FROM public.stripe_events AS c
                WHERE c.type = 'charge.dispute.closed'
                  AND c.dispute_id = e.dispute_id);
    END IF;

    SELECT coalesce(
             jsonb_agg(
               jsonb_build_object(
                 'id', m.id,
                 'code', m.module_code,
                 'source', m.source,
                 'startsAt', m.starts_at,
                 'endsAt', m.ends_at,
                 'active', v_shop.status <> 'closed' AND m.starts_at <= now()
                           AND (m.ends_at IS NULL OR m.ends_at > now()))
               ORDER BY m.module_code, m.starts_at, m.id),
             '[]'::jsonb)
      INTO v_modules
      FROM public.shop_modules AS m
     WHERE m.shop_id = p_shop_id;

    SELECT coalesce(
             jsonb_agg(
               jsonb_build_object(
                 'id', i.id,
                 'kind', i.kind,
                 'stripeInvoiceId', i.stripe_invoice_id,
                 'refundId', i.refund_id,
                 'documentNumber', i.document_number,
                 'documentDate', to_char(i.document_date, 'YYYY-MM-DD'),
                 'amountCents', i.amount_cents,
                 'status', i.status,
                 'error', i.error,
                 'issuedAt', i.issued_at,
                 'createdAt', i.created_at)
               ORDER BY i.created_at DESC, i.id DESC),
             '[]'::jsonb)
      INTO v_invoices
      FROM (
        SELECT x.*
          FROM public.sdi_invoices AS x
         WHERE x.shop_id = p_shop_id
         ORDER BY x.created_at DESC, x.id DESC
         LIMIT 50
      ) AS i;

    RETURN jsonb_build_object(
      'shop', jsonb_build_object(
        'id', v_shop.id,
        'name', v_shop.name,
        'subdomain', v_shop.subdomain,
        'status', v_shop.status,
        'isTest', v_shop.is_test,
        'createdAt', v_shop.created_at,
        'lastActivityAt', GREATEST(v_shop.created_at, v_shop.last_activity_at, v_shop.reopened_at),
        'closedAt', v_shop.closed_at,
        'reopenedAt', v_shop.reopened_at,
        'reopenUntil',
          CASE
            WHEN v_shop.status = 'closed'
                 AND v_shop.closed_at >= now() - make_interval(days => v_retention)
                 AND v_shop.purge_requested_at IS NULL
              THEN v_shop.closed_at + make_interval(days => v_retention)
          END,
        'purgeRequestedAt', v_shop.purge_requested_at,
        'legalName', v_shop.legal_name,
        'vatNumber', v_shop.vat_number,
        'taxCode', v_shop.tax_code,
        'sdiCode', v_shop.sdi_code,
        'pec', v_shop.pec,
        'address', v_shop.address,
        'fiscalComplete',
          coalesce(
            v_shop.legal_name ~ '[^[:space:]]'
            AND jsonb_typeof(v_shop.address -> 'street') = 'string'
            AND (v_shop.address ->> 'street') ~ '[^[:space:]]'
            AND jsonb_typeof(v_shop.address -> 'city') = 'string'
            AND (v_shop.address ->> 'city') ~ '[^[:space:]]'
            AND jsonb_typeof(v_shop.address -> 'zip') = 'string'
            AND (v_shop.address ->> 'zip') ~ '[^[:space:]]'
            AND jsonb_typeof(v_shop.address -> 'province') = 'string'
            AND (v_shop.address ->> 'province') ~ '[^[:space:]]'
            AND (coalesce(v_shop.vat_number ~ '[^[:space:]]', false)
                 OR coalesce(v_shop.tax_code ~ '[^[:space:]]', false))
            AND (coalesce(v_shop.sdi_code ~ '[^[:space:]]', false) OR coalesce(v_shop.pec ~ '[^[:space:]]', false)),
            false),
        'activeOwners', v_owners,
        'hasOwnerInvite', v_owner_invite),
      'billing', jsonb_build_object(
        'stripeCustomerId', v_sub.stripe_customer_id,
        'stripeSubscriptionId', v_sub.stripe_subscription_id,
        'stripeStatus', v_sub.stripe_status,
        'planCode', v_sub.plan_code,
        'currentPeriodEnd', v_sub.current_period_end,
        'cancelAtPeriodEnd', coalesce(v_sub.cancel_at_period_end, false),
        'lastPaidAt', v_sub.last_paid_at,
        'lastPaymentFailedAt', v_sub.last_payment_failed_at,
        'graceStartedAt', v_shop.grace_started_at,
        'graceDaysLeft',
          CASE
            WHEN v_shop.status = 'payment_failed' THEN
              greatest(
                0,
                ((coalesce(v_shop.grace_started_at, now()) + make_interval(hours => 24 * v_grace_days))
                   AT TIME ZONE 'Europe/Rome')::date
                - (now() AT TIME ZONE 'Europe/Rome')::date)
          END,
        'suspendedAt', v_shop.suspended_at,
        'openDisputes', v_disputes),
      'modules', v_modules,
      'invoices', v_invoices);
  END
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.admin_shop_summary(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.admin_shop_summary(uuid) TO app_user;
--> statement-breakpoint

-- admin_list_sdi_invoices: le fatture elettroniche di tutti i negozi per il pannello (ADM-014), dalla più recente
-- (created_at, poi id), con nome e sottodominio del negozio, numero e data del documento e reissued, vero per una riga
-- rejected il cui documento (la fattura Stripe per kind invoice, il rimborso per credit_note) ha già una riga non
-- rejected: la stessa regola di sdi_invoices_stale. p_status nullo → tutti gli stati; un valore fuori dai cinque stati
-- → 22023. Limite fra 1 e 200 (nullo → 50), offset negativo o nullo → 0. U.
CREATE FUNCTION public.admin_list_sdi_invoices(p_status text, p_limit int, p_offset int)
  RETURNS TABLE (
    id uuid, shop_id uuid, shop_name text, shop_subdomain text, stripe_invoice_id text, kind text, refund_id text,
    amount_cents int, status text, error text, document_number text, document_date date, issued_at timestamptz,
    created_at timestamptz, reissued boolean)
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  #variable_conflict use_column
  BEGIN
    IF public.app_shop_id() IS NOT NULL OR NOT coalesce(public.is_platform_admin(public.app_user_id()), false) THEN
      RAISE EXCEPTION 'admin_list_sdi_invoices: serve un amministratore della piattaforma, senza contesto di negozio'
        USING ERRCODE = '42501';
    END IF;
    IF p_status IS NOT NULL AND p_status NOT IN ('queued', 'sent', 'accepted', 'rejected', 'error') THEN
      RAISE EXCEPTION 'admin_list_sdi_invoices: stato non valido' USING ERRCODE = '22023';
    END IF;
    RETURN QUERY
      SELECT i.id, i.shop_id, s.name, s.subdomain, i.stripe_invoice_id, i.kind, i.refund_id, i.amount_cents, i.status,
             i.error, i.document_number, i.document_date, i.issued_at, i.created_at,
             (i.status = 'rejected'
              AND EXISTS (
                SELECT 1
                  FROM public.sdi_invoices AS o
                 WHERE o.status <> 'rejected'
                   AND o.kind = i.kind
                   AND ((i.kind = 'invoice' AND o.stripe_invoice_id = i.stripe_invoice_id)
                        OR (i.kind = 'credit_note' AND o.refund_id = i.refund_id))))
        FROM public.sdi_invoices AS i
        JOIN public.shops AS s ON s.id = i.shop_id
       WHERE p_status IS NULL OR i.status = p_status
       ORDER BY i.created_at DESC, i.id DESC
       LIMIT least(greatest(coalesce(p_limit, 50), 1), 200)
      OFFSET greatest(coalesce(p_offset, 0), 0);
  END
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.admin_list_sdi_invoices(text, int, int) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.admin_list_sdi_invoices(text, int, int) TO app_user;
