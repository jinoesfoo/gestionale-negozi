-- Permessi, RLS, trigger di sola aggiunta e funzioni di piattaforma della fattura elettronica (05 BIL-016, BIL-013 e
-- §Tabelle; 00 R-DATI-4 e R-DATI-9; 02 §Funzioni di piattaforma, NEG-006, NEG-012; note del piano di BIL-T11,
-- decisioni 2, 3 e 6, e correzione di dettaglio 1 della fase test). Le tabelle nascono nella migrazione generata 0037,
-- applicata nella stessa transazione: nessun momento le vede con i permessi predefiniti di roles.sql.tpl.

-- sdi_invoices: tabella di negozio con la policy standard. app_user la legge (la pagina /fatture e la route di
-- download); app_worker la legge, inserisce le righe (billing.sync, la riemissione di invoicing.sdi: l'INSERT porta già
-- importo, bollo, righe, numero e data) e aggiorna solo le colonne di stato tecnico. Nessun DELETE per nessuno.
REVOKE ALL ON public.sdi_invoices FROM app_user, app_worker;
--> statement-breakpoint
GRANT SELECT ON public.sdi_invoices TO app_user;
--> statement-breakpoint
GRANT SELECT, INSERT ON public.sdi_invoices TO app_worker;
--> statement-breakpoint
GRANT UPDATE (provider_id, status, issued_at, error) ON public.sdi_invoices TO app_worker;
--> statement-breakpoint
ALTER TABLE public.sdi_invoices ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.sdi_invoices FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY shop_isolation ON public.sdi_invoices
  USING (shop_id = public.app_shop_id())
  WITH CHECK (shop_id = public.app_shop_id());
--> statement-breakpoint

-- Un numero di documento vale una volta per anno fra le righe non rejected, fra tutti i negozi e fra fatture e note di
-- credito (una sola serie, decisione 2); la riga riemessa riusa il numero della rejected (decisione 6).
CREATE UNIQUE INDEX sdi_invoices_document_number_uniq
  ON public.sdi_invoices ((EXTRACT(YEAR FROM document_date)), document_number)
  WHERE status <> 'rejected';
--> statement-breakpoint
-- Le righe che interroga invoicing.pollStatus (sdi_invoices_pending_status).
CREATE INDEX sdi_invoices_pending_idx ON public.sdi_invoices (created_at) WHERE status IN ('queued', 'sent');
--> statement-breakpoint

-- issued_invoices_archive e sdi_document_counters: tabelle di piattaforma, nessun permesso ai ruoli di runtime. Le
-- scrivono solo purge_shop e sdi_document_number_next; l'archivio si legge con admin_list_archived_invoices.
REVOKE ALL ON public.issued_invoices_archive FROM app_user, app_worker;
--> statement-breakpoint
REVOKE ALL ON public.sdi_document_counters FROM app_user, app_worker;
--> statement-breakpoint

-- append_only_guard di sdi_invoices (R-DATI-9; 05 §Tabelle): rifiuta sempre il DELETE (purge_shop lo disattiva nella
-- sua transazione) e, sull'UPDATE, ogni cambio dei dati del documento e un provider_id già scritto; lascia cambiare le
-- colonne di stato tecnico e created_at, che i test retrodatano (00 §5). Vale anche per il proprietario. Messaggi
-- senza valori.
CREATE FUNCTION public.sdi_invoices_append_only_guard()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
  AS $$
  BEGIN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'sdi_invoices: le righe non si cancellano (R-DATI-9)' USING ERRCODE = '55000';
    END IF;
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.shop_id IS DISTINCT FROM OLD.shop_id
       OR NEW.stripe_invoice_id IS DISTINCT FROM OLD.stripe_invoice_id
       OR NEW.kind IS DISTINCT FROM OLD.kind
       OR NEW.refund_id IS DISTINCT FROM OLD.refund_id
       OR NEW.amount_cents IS DISTINCT FROM OLD.amount_cents
       OR NEW.bollo_cents IS DISTINCT FROM OLD.bollo_cents
       OR NEW.document_number IS DISTINCT FROM OLD.document_number
       OR NEW.document_date IS DISTINCT FROM OLD.document_date
       OR NEW.stripe_invoice_number IS DISTINCT FROM OLD.stripe_invoice_number
       OR NEW.lines IS DISTINCT FROM OLD.lines THEN
      RAISE EXCEPTION 'sdi_invoices: i dati del documento non cambiano dopo l''inserimento (R-DATI-9)'
        USING ERRCODE = '55000';
    END IF;
    IF OLD.provider_id IS NOT NULL AND NEW.provider_id IS DISTINCT FROM OLD.provider_id THEN
      RAISE EXCEPTION 'sdi_invoices: provider_id si scrive una volta sola (R-DATI-9)' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
  END
  $$;
--> statement-breakpoint
-- append_only_guard di issued_invoices_archive: rifiuta sempre UPDATE e DELETE, anche per il proprietario.
CREATE FUNCTION public.issued_invoices_archive_append_only_guard()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
  AS $$
  BEGIN
    RAISE EXCEPTION 'issued_invoices_archive: le righe non si modificano né si cancellano (R-DATI-9)'
      USING ERRCODE = '55000';
  END
  $$;
--> statement-breakpoint
-- append_only_guard_truncate, uguale per ogni tabella di sola aggiunta: TRUNCATE non attiva i trigger di riga.
CREATE FUNCTION public.append_only_guard_reject_truncate()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
  AS $$
  BEGIN
    RAISE EXCEPTION '%: TRUNCATE non ammesso su una tabella di sola aggiunta (R-DATI-9)', TG_TABLE_NAME
      USING ERRCODE = '55000';
  END
  $$;
--> statement-breakpoint
CREATE TRIGGER append_only_guard
  BEFORE UPDATE OR DELETE ON public.sdi_invoices
  FOR EACH ROW EXECUTE FUNCTION public.sdi_invoices_append_only_guard();
--> statement-breakpoint
CREATE TRIGGER append_only_guard_truncate
  BEFORE TRUNCATE ON public.sdi_invoices
  FOR EACH STATEMENT EXECUTE FUNCTION public.append_only_guard_reject_truncate();
--> statement-breakpoint
CREATE TRIGGER append_only_guard
  BEFORE UPDATE OR DELETE ON public.issued_invoices_archive
  FOR EACH ROW EXECUTE FUNCTION public.issued_invoices_archive_append_only_guard();
--> statement-breakpoint
CREATE TRIGGER append_only_guard_truncate
  BEFORE TRUNCATE ON public.issued_invoices_archive
  FOR EACH STATEMENT EXECUTE FUNCTION public.append_only_guard_reject_truncate();
--> statement-breakpoint

-- sdi_document_number_next: il numero successivo del contatore dell'anno (decisione 2), nella transazione di chi
-- chiama, che inserisce la riga di sdi_invoices: un annullamento restituisce anche il numero. Anno nullo o fuori da
-- 2000–2999 → 22023. W.
CREATE FUNCTION public.sdi_document_number_next(p_year int)
  RETURNS int
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_number int;
  BEGIN
    IF p_year IS NULL OR p_year < 2000 OR p_year > 2999 THEN
      RAISE EXCEPTION 'sdi_document_number_next: anno non valido' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.sdi_document_counters AS c (year, last_number)
    VALUES (p_year, 1)
    ON CONFLICT (year) DO UPDATE SET last_number = c.last_number + 1
    RETURNING c.last_number INTO v_number;
    RETURN v_number;
  END
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.sdi_document_number_next(int) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.sdi_document_number_next(int) TO app_worker;
--> statement-breakpoint

-- sdi_invoices_pending_status: le righe sent e le queued create da più di 15 minuti, di tutti i negozi tranne quelli
-- is_test con purge_requested_at (02, regola generale), con il numero del documento per l'avviso di scarto. Il worker
-- poi apre withShop per aggiornare le sent e riaccoda invoicing.sdi per le queued. W.
CREATE FUNCTION public.sdi_invoices_pending_status()
  RETURNS TABLE (
    id uuid, shop_id uuid, status text, provider_id text, stripe_invoice_id text, kind text, refund_id text,
    document_number text)
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT i.id, i.shop_id, i.status, i.provider_id, i.stripe_invoice_id, i.kind, i.refund_id, i.document_number
      FROM public.sdi_invoices AS i
      JOIN public.shops AS s ON s.id = i.shop_id
     WHERE (i.status = 'sent' OR (i.status = 'queued' AND i.created_at < now() - interval '15 minutes'))
       AND NOT (s.is_test AND s.purge_requested_at IS NOT NULL)
     ORDER BY i.created_at, i.id
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.sdi_invoices_pending_status() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.sdi_invoices_pending_status() TO app_worker;
--> statement-breakpoint

-- sdi_invoices_stale: le righe error e rejected create da più di p_days giorni, di tutti i negozi tranne quelli is_test
-- con purge_requested_at; una rejected si salta se lo stesso documento (la fattura Stripe per kind invoice, il rimborso
-- per credit_note) ha una riga non rejected, cioè è già stato riemesso. p_days nullo o negativo → 22023. U, W.
CREATE FUNCTION public.sdi_invoices_stale(p_days int)
  RETURNS TABLE (id uuid, shop_id uuid, status text, error text, issued_at timestamptz)
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  #variable_conflict use_column
  BEGIN
    IF p_days IS NULL OR p_days < 0 THEN
      RAISE EXCEPTION 'sdi_invoices_stale: p_days non valido' USING ERRCODE = '22023';
    END IF;
    RETURN QUERY
      SELECT i.id, i.shop_id, i.status, i.error, i.issued_at
        FROM public.sdi_invoices AS i
        JOIN public.shops AS s ON s.id = i.shop_id
       WHERE i.status IN ('error', 'rejected')
         AND i.created_at < now() - make_interval(days => p_days)
         AND NOT (s.is_test AND s.purge_requested_at IS NOT NULL)
         AND NOT (
           i.status = 'rejected'
           AND EXISTS (
             SELECT 1
               FROM public.sdi_invoices AS o
              WHERE o.status <> 'rejected'
                AND o.kind = i.kind
                AND ((i.kind = 'invoice' AND o.stripe_invoice_id = i.stripe_invoice_id)
                     OR (i.kind = 'credit_note' AND o.refund_id = i.refund_id))))
       ORDER BY i.created_at, i.id;
  END
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.sdi_invoices_stale(int) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.sdi_invoices_stale(int) TO app_user, app_worker;
--> statement-breakpoint

-- admin_list_archived_invoices: le righe dell'archivio per il pannello (area 07), con la ricerca per ragione sociale
-- (contenuta, senza distinzione di maiuscole), P.IVA, codice fiscale, id della fattura Stripe o numero del documento
-- (uguali); dalla più recente. Solo un amministratore (is_platform_admin(app_user_id())), altrimenti
-- insufficient_privilege (42501), con il limite dichiarato in R-DATI-5. Limite fra 1 e 200 (predefinito 50). U.
CREATE FUNCTION public.admin_list_archived_invoices(p_search text, p_limit int, p_offset int)
  RETURNS TABLE (
    id uuid, source_shop_id uuid, shop_legal_name text, shop_vat_number text, shop_tax_code text,
    stripe_invoice_id text, kind text, refund_id text, provider_id text, status text, amount_cents int,
    bollo_cents int, document_number text, document_date date, issued_at timestamptz, archived_at timestamptz)
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_search text := nullif(btrim(coalesce(p_search, '')), '');
  BEGIN
    IF NOT coalesce(public.is_platform_admin(public.app_user_id()), false) THEN
      RAISE EXCEPTION USING
        ERRCODE = 'insufficient_privilege',
        MESSAGE = 'admin_list_archived_invoices: serve un amministratore della piattaforma.';
    END IF;
    RETURN QUERY
      SELECT a.id, a.source_shop_id, a.shop_legal_name, a.shop_vat_number, a.shop_tax_code, a.stripe_invoice_id,
             a.kind, a.refund_id, a.provider_id, a.status, a.amount_cents, a.bollo_cents, a.document_number,
             a.document_date, a.issued_at, a.archived_at
        FROM public.issued_invoices_archive AS a
       WHERE v_search IS NULL
          OR position(lower(v_search) IN lower(coalesce(a.shop_legal_name, ''))) > 0
          OR a.shop_vat_number = v_search
          OR a.shop_tax_code = upper(v_search)
          OR a.stripe_invoice_id = v_search
          OR a.document_number = v_search
       ORDER BY a.archived_at DESC, a.id
       LIMIT least(greatest(coalesce(p_limit, 50), 1), 200)
      OFFSET greatest(coalesce(p_offset, 0), 0);
  END
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.admin_list_archived_invoices(text, int, int) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.admin_list_archived_invoices(text, int, int) TO app_user;
--> statement-breakpoint

-- purge_shop, sostituita con le stesse proprietà (02, riga di purge_shop; 05 BIL-013 e §Tabelle): come in 0036, più
-- il passo 1b, subito dopo la regola di cancellazione e prima di qualunque cancellazione: per un negozio non is_test
-- copia in issued_invoices_archive le righe di sdi_invoices arrivate allo SDI (sent, accepted, rejected; queued ed
-- error no), con ragione sociale, P.IVA e codice fiscale del negozio letti nella stessa riga bloccata; archivedInvoices
-- della riga shop_purged è il numero delle righe copiate. Un errore dopo la copia annulla anche la copia.
CREATE OR REPLACE FUNCTION public.purge_shop(p_shop_id uuid)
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
    v_archived int := 0;
  BEGIN
    SELECT (c.value #>> '{}')::int INTO v_retention
      FROM public.platform_config AS c
     WHERE c.key = 'closedRetentionDays';
    IF v_retention IS NULL OR v_retention < 1 THEN
      RAISE EXCEPTION 'purge_shop: closedRetentionDays di platform_config mancante o non valido'
        USING ERRCODE = '22023';
    END IF;

    -- 1. Il negozio, bloccato, e la regola di cancellazione.
    SELECT s.status, s.closed_at, s.is_test, s.purge_requested_at, s.legal_name, s.vat_number, s.tax_code
      INTO v_shop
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

    -- 1b. (BIL-T11) La copia delle fatture e delle note di credito emesse dalla piattaforma, solo per un negozio non
    -- is_test e solo per le righe arrivate allo SDI.
    IF NOT v_shop.is_test THEN
      INSERT INTO public.issued_invoices_archive
        (id, source_shop_id, shop_legal_name, shop_vat_number, shop_tax_code, stripe_invoice_id, kind, refund_id,
         provider_id, status, amount_cents, bollo_cents, document_number, document_date, issued_at)
      SELECT i.id, i.shop_id, v_shop.legal_name, v_shop.vat_number, v_shop.tax_code, i.stripe_invoice_id, i.kind,
             i.refund_id, i.provider_id, i.status, i.amount_cents, i.bollo_cents, i.document_number, i.document_date,
             i.issued_at
        FROM public.sdi_invoices AS i
       WHERE i.shop_id = p_shop_id
         AND i.status IN ('sent', 'accepted', 'rejected')
       ORDER BY i.created_at, i.id;
      GET DIAGNOSTICS v_archived = ROW_COUNT;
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
                               'archivedInvoices', v_archived));
  END
  $$;
