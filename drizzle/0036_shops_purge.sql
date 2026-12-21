-- Cancellazione dei negozi (05 BIL-013, BIL-T09; 02 §Funzioni di piattaforma, righe 150-152; note del piano di
-- BIL-T09, decisioni 1, 2, 3 e 14; 00 R-DATI-9). Tre funzioni di piattaforma SECURITY DEFINER di app_owner (BYPASSRLS:
-- il worker, senza contesto di negozio, sotto RLS non vedrebbe le righe), search_path fisso, eseguibili solo da
-- app_worker (W); il comando admin:purge-test-shops chiama purge_shop con la connessione del proprietario. OPS-T08
-- sostituisce shops_to_purge (has_active_export letta da exports) e BIL-T11 sostituisce purge_shop (copia delle fatture
-- in issued_invoices_archive), con CREATE OR REPLACE e le stesse proprietà. Tutte VOLATILE: le prime due scrivono, e
-- purge_shop cancella.

-- shops_to_purge: i negozi closed (mai gli is_test) da avvisare o da cancellare, a giorni di calendario di Roma
-- (decisioni 1 e 3). Per un negozio chiuso il giorno G, con conservazione R (closedRetentionDays di platform_config):
-- - avviso: da G + R + 1 − p_notice_days la funzione prenota la colonna purge_notice_sent_at con now() della
--   transazione (UPDATE … WHERE purge_notice_sent_at IS NULL … RETURNING: l'avviso parte una volta sola, anche con due
--   chiamate concorrenti) e restituisce la riga con notify true e purge_on il più tardo fra G + R + 1 e oggi +
--   p_notice_days;
-- - cancellazione: un negozio il cui avviso era già prenotato prima della chiamata, il giorno N, torna con notify false
--   quando il più tardo fra G + R + 1 e N + p_notice_days (purge_on) è arrivato e closed_at è più vecchio di R giorni
--   come intervallo (la regola di purge_shop: alle 3:00 l'intervallo è sempre già passato, anche col cambio dell'ora).
-- Una riga prenotata da questa chiamata ha N = oggi e non è mai anche da cancellare (p_notice_days è almeno 1).
-- has_active_export è sempre false: exports nasce in OPS-T08. p_notice_days nullo o minore di 1: 22023.
-- La prenotazione e il suo rilascio sono scritture di servizio esenti dal registro (08 OPS-020,
-- src/config/audit-exempt.ts).
CREATE FUNCTION public.shops_to_purge(p_notice_days int)
  RETURNS TABLE (shop_id uuid, closed_at timestamptz, purge_on date, notify boolean, has_active_export boolean)
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_retention int;
    v_today date := (now() AT TIME ZONE 'Europe/Rome')::date;
  BEGIN
    IF p_notice_days IS NULL OR p_notice_days < 1 THEN
      RAISE EXCEPTION 'shops_to_purge: p_notice_days deve essere almeno 1' USING ERRCODE = '22023';
    END IF;
    SELECT (c.value #>> '{}')::int INTO v_retention
      FROM public.platform_config AS c
     WHERE c.key = 'closedRetentionDays';
    IF v_retention IS NULL OR v_retention < 1 THEN
      RAISE EXCEPTION 'shops_to_purge: closedRetentionDays di platform_config mancante o non valido'
        USING ERRCODE = '22023';
    END IF;

    -- Le prenotazioni dell'avviso.
    RETURN QUERY
      WITH reserved AS (
        UPDATE public.shops AS s
           SET purge_notice_sent_at = now()
         WHERE s.status = 'closed'
           AND NOT s.is_test
           AND s.closed_at IS NOT NULL
           AND s.purge_notice_sent_at IS NULL
           AND (s.closed_at AT TIME ZONE 'Europe/Rome')::date + v_retention + 1 - p_notice_days <= v_today
        RETURNING s.id, s.closed_at
      )
      SELECT r.id,
             r.closed_at,
             GREATEST((r.closed_at AT TIME ZONE 'Europe/Rome')::date + v_retention + 1, v_today + p_notice_days),
             true,
             false
        FROM reserved AS r
       ORDER BY r.id;

    -- I negozi da cancellare, avvisati da almeno p_notice_days giorni di calendario.
    RETURN QUERY
      SELECT s.id,
             s.closed_at,
             GREATEST((s.closed_at AT TIME ZONE 'Europe/Rome')::date + v_retention + 1,
                      (s.purge_notice_sent_at AT TIME ZONE 'Europe/Rome')::date + p_notice_days),
             false,
             false
        FROM public.shops AS s
       WHERE s.status = 'closed'
         AND NOT s.is_test
         AND s.closed_at IS NOT NULL
         AND s.purge_notice_sent_at IS NOT NULL
         AND GREATEST((s.closed_at AT TIME ZONE 'Europe/Rome')::date + v_retention + 1,
                      (s.purge_notice_sent_at AT TIME ZONE 'Europe/Rome')::date + p_notice_days) <= v_today
         AND s.closed_at < now() - make_interval(days => v_retention)
       ORDER BY s.id;
  END
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.shops_to_purge(int) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.shops_to_purge(int) TO app_worker;
--> statement-breakpoint

-- shops_purge_notice_release: azzera purge_notice_sent_at di un negozio closed non is_test (decisione 2). shops.purge
-- la chiama quando per quel negozio l'email a un titolare o l'avviso all'amministratore non si accodano: l'avviso si
-- riprova al giro dopo e la cancellazione slitta. Nessun effetto, e nessun errore, per gli altri negozi o per un id
-- senza negozio.
CREATE FUNCTION public.shops_purge_notice_release(p_shop_id uuid)
  RETURNS void
  LANGUAGE sql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    UPDATE public.shops AS s
       SET purge_notice_sent_at = NULL
     WHERE s.id = p_shop_id
       AND s.status = 'closed'
       AND NOT s.is_test
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.shops_purge_notice_release(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.shops_purge_notice_release(uuid) TO app_worker;
--> statement-breakpoint

-- purge_shop: cancella un negozio con tutte le sue righe (05 BIL-013; 02 riga 151; decisione 14). Nell'ordine:
-- 1. blocca la riga del negozio (FOR UPDATE): inesistente → P0002; non cancellabile → 55000. Cancellabile vuol dire
--    closed da più dei giorni di conservazione, come intervallo da closed_at (closed_at < now() − R giorni), oppure
--    is_test con purge_requested_at impostato. I messaggi non contengono valori;
-- 2. raccoglie gli utenti delle membership del negozio, di ogni stato, prima di cancellare qualcosa;
-- 3. trova le tabelle di public con una colonna shop_id (lo stesso criterio del test di separazione, NEG-T05) e le
--    ordina dalle chiavi esterne fra loro, le figlie prima delle madri: si ignorano le chiavi di una tabella verso sé
--    stessa (le righe di storno di R-DATI-9 si tolgono con lo stesso DELETE) e quelle verso tabelle non scoperte; un
--    ciclo fra tabelle diverse → 55000, prima di cancellare;
-- 4. disattiva i trigger append_only_guard di R-DATI-9 delle tabelle scoperte che li hanno (cercati per nome in
--    pg_trigger: in BIL-T09 nessuna tabella li ha, sdi_invoices arriva in BIL-T11), cancella con DELETE per negozio,
--    mai TRUNCATE (append_only_guard_truncate resta sempre attivo), e li riattiva come erano prima del ritorno; se la
--    cancellazione fallisce, la transazione annulla anche la disattivazione;
-- 5. cancella la riga di shops;
-- 6. blocca gli utenti raccolti (FOR UPDATE, in ordine di id: una membership nuova li aspetta) e cancella quelli
--    rimasti senza membership di nessuno stato e non presenti in platform_admins (anche con active false), con le
--    righe di "verification" il cui "value" è il loro id, two_factor_failures, known_logins, "session", "account",
--    "passkey", "twoFactor" e "user": per queste tabelle si usa solo l'insieme degli utenti cancellati;
-- 7. scrive la riga di piattaforma shop_purged (attore system, oggetto il negozio, after { isTest, deletedUsers,
--    archivedInvoices }, con archivedInvoices 0 fino a BIL-T11).
CREATE FUNCTION public.purge_shop(p_shop_id uuid)
  RETURNS void
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_retention int;
    v_shop record;
    v_members text[];
    v_deleted text[];
    v_tables oid[];
    v_remaining oid[];
    v_ready oid[];
    v_order oid[] := '{}';
    v_guarded oid[];
    v_guard_modes "char"[];
    v_table oid;
    v_index int;
  BEGIN
    SELECT (c.value #>> '{}')::int INTO v_retention
      FROM public.platform_config AS c
     WHERE c.key = 'closedRetentionDays';
    IF v_retention IS NULL OR v_retention < 1 THEN
      RAISE EXCEPTION 'purge_shop: closedRetentionDays di platform_config mancante o non valido'
        USING ERRCODE = '22023';
    END IF;

    -- 1. Il negozio, bloccato, e la regola di cancellazione.
    SELECT s.status, s.closed_at, s.is_test, s.purge_requested_at INTO v_shop
      FROM public.shops AS s
     WHERE s.id = p_shop_id
       FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'purge_shop: negozio inesistente' USING ERRCODE = 'P0002';
    END IF;
    IF NOT coalesce(
         (v_shop.status = 'closed'
          AND v_shop.closed_at IS NOT NULL
          AND v_shop.closed_at < now() - make_interval(days => v_retention))
         OR (v_shop.is_test AND v_shop.purge_requested_at IS NOT NULL),
         false) THEN
      RAISE EXCEPTION 'purge_shop: il negozio non è cancellabile'
        USING ERRCODE = '55000',
              DETAIL = 'Si cancellano solo i negozi closed da più dei giorni di conservazione e quelli is_test con '
                       || 'purge_requested_at.';
    END IF;

    -- 2. I membri del negozio, di ogni stato.
    v_members := ARRAY(
      SELECT DISTINCT m.user_id FROM public.memberships AS m WHERE m.shop_id = p_shop_id ORDER BY m.user_id
    );

    -- 3. Le tabelle con shop_id, figlie prima delle madri.
    v_tables := ARRAY(
      SELECT c.oid
        FROM pg_catalog.pg_class AS c
        JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
        JOIN pg_catalog.pg_attribute AS a
          ON a.attrelid = c.oid AND a.attname = 'shop_id' AND a.attnum > 0 AND NOT a.attisdropped
       WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
       ORDER BY c.relname
    );
    v_remaining := v_tables;
    WHILE cardinality(v_remaining) > 0 LOOP
      -- Pronte: le tabelle che nessuna delle altre rimaste rimanda con una chiave esterna.
      v_ready := ARRAY(
        SELECT t.relid
          FROM unnest(v_remaining) AS t(relid)
          JOIN pg_catalog.pg_class AS c ON c.oid = t.relid
         WHERE NOT EXISTS (
                 SELECT 1
                   FROM pg_catalog.pg_constraint AS k
                  WHERE k.contype = 'f'
                    AND k.confrelid = t.relid
                    AND k.conrelid <> t.relid
                    AND k.conrelid = ANY (v_remaining))
         ORDER BY c.relname
      );
      IF cardinality(v_ready) = 0 THEN
        RAISE EXCEPTION 'purge_shop: ciclo di chiavi esterne fra tabelle con shop_id' USING ERRCODE = '55000';
      END IF;
      v_order := v_order || v_ready;
      v_remaining := ARRAY(SELECT t.relid FROM unnest(v_remaining) AS t(relid) WHERE t.relid <> ALL (v_ready));
    END LOOP;

    -- 4. Trigger di sola aggiunta disattivati, cancellazione per negozio, trigger riattivati come prima.
    SELECT coalesce(array_agg(g.tgrelid ORDER BY g.tgrelid), '{}'),
           coalesce(array_agg(g.tgenabled ORDER BY g.tgrelid), '{}')
      INTO v_guarded, v_guard_modes
      FROM pg_catalog.pg_trigger AS g
     WHERE g.tgrelid = ANY (v_tables)
       AND g.tgname = 'append_only_guard'
       AND NOT g.tgisinternal
       AND g.tgenabled <> 'D';
    FOREACH v_table IN ARRAY v_guarded LOOP
      EXECUTE format('ALTER TABLE public.%I DISABLE TRIGGER append_only_guard',
                     (SELECT c.relname FROM pg_catalog.pg_class AS c WHERE c.oid = v_table));
    END LOOP;
    FOREACH v_table IN ARRAY v_order LOOP
      EXECUTE format('DELETE FROM public.%I WHERE shop_id = $1',
                     (SELECT c.relname FROM pg_catalog.pg_class AS c WHERE c.oid = v_table))
        USING p_shop_id;
    END LOOP;
    FOR v_index IN 1 .. cardinality(v_guarded) LOOP
      EXECUTE format('ALTER TABLE public.%I ENABLE %s TRIGGER append_only_guard',
                     (SELECT c.relname FROM pg_catalog.pg_class AS c WHERE c.oid = v_guarded[v_index]),
                     CASE v_guard_modes[v_index] WHEN 'A' THEN 'ALWAYS' WHEN 'R' THEN 'REPLICA' ELSE '' END);
    END LOOP;

    -- 5. La riga del negozio.
    DELETE FROM public.shops AS s WHERE s.id = p_shop_id;

    -- 6. Gli utenti rimasti senza negozi e non amministratori.
    PERFORM 1 FROM public."user" AS u WHERE u."id" = ANY (v_members) ORDER BY u."id" FOR UPDATE;
    v_deleted := ARRAY(
      SELECT u."id"
        FROM public."user" AS u
       WHERE u."id" = ANY (v_members)
         AND NOT EXISTS (SELECT 1 FROM public.memberships AS m WHERE m.user_id = u."id")
         AND NOT EXISTS (SELECT 1 FROM public.platform_admins AS a WHERE a.user_id = u."id")
       ORDER BY u."id"
    );
    DELETE FROM public."verification" AS v WHERE v."value" = ANY (v_deleted);
    DELETE FROM public.two_factor_failures AS f WHERE f.user_id = ANY (v_deleted);
    DELETE FROM public.known_logins AS l WHERE l.user_id = ANY (v_deleted);
    DELETE FROM public."session" AS x WHERE x."userId" = ANY (v_deleted);
    DELETE FROM public."account" AS x WHERE x."userId" = ANY (v_deleted);
    DELETE FROM public."passkey" AS x WHERE x."userId" = ANY (v_deleted);
    DELETE FROM public."twoFactor" AS x WHERE x."userId" = ANY (v_deleted);
    DELETE FROM public."user" AS u WHERE u."id" = ANY (v_deleted);

    -- 7. La riga di piattaforma.
    INSERT INTO public.audit_log (shop_id, actor_type, actor_user_id, action, object_type, object_id, after)
    VALUES (NULL, 'system', NULL, 'shop_purged', 'shop', p_shop_id::text,
            jsonb_build_object('isTest', v_shop.is_test,
                               'deletedUsers', cardinality(v_deleted),
                               'archivedInvoices', 0));
  END
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.purge_shop(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.purge_shop(uuid) TO app_worker;
