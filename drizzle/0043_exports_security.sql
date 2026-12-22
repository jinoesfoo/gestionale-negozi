-- Permessi, RLS e funzioni di piattaforma dell'esportazione e del registro (08 OPS-022, OPS-023, OPS-030, OPS-031,
-- §Esportazione, §Registro; 02 §Funzioni di piattaforma, NEG-006, NEG-012; 05 BIL-013; note del piano di OPS-T08,
-- decisioni 1 e 2). La tabella exports nasce nella migrazione generata 0042, applicata nella stessa transazione:
-- nessun momento la vede con i permessi predefiniti di roles.sql.tpl. Le funzioni sono SECURITY DEFINER di app_owner
-- (BYPASSRLS), con search_path fisso e nomi qualificati, REVOKE da PUBLIC ed EXECUTE solo ai ruoli della colonna
-- "Ruoli" di 02.

-- exports: tabella di negozio con la policy standard. app_user legge e inserisce le sole shop_id e requested_by (la
-- riga nasce queued, con id e created_at dai DEFAULT); app_worker legge e aggiorna stato, chiave, dimensione e
-- scadenza. Nessun DELETE: le righe seguono il negozio (ON DELETE CASCADE, purge_shop).
REVOKE ALL ON public.exports FROM app_user, app_worker;
--> statement-breakpoint
GRANT SELECT ON public.exports TO app_user, app_worker;
--> statement-breakpoint
GRANT INSERT (shop_id, requested_by) ON public.exports TO app_user;
--> statement-breakpoint
GRANT UPDATE (status, object_key, size_bytes, expires_at) ON public.exports TO app_worker;
--> statement-breakpoint
ALTER TABLE public.exports ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.exports FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY shop_isolation ON public.exports
  USING (shop_id = public.app_shop_id())
  WITH CHECK (shop_id = public.app_shop_id());
--> statement-breakpoint

-- exports_to_expire: le esportazioni da chiudere per exports.cleanup (OPS-031; decisione 2). Le righe non expired con
-- created_at più vecchio dei giorni di exportRetentionDays (platform_config, errore se manca o non è valido), più
-- quelle ancora queued o running da più di un giorno (lavoro perso); escluse quelle dei negozi is_test con
-- purge_requested_at (le cancella admin:purge-test-shops con i file del negozio). status serve a exports.cleanup per
-- scegliere fra expired e failed; object_key è com'è nella riga.
CREATE FUNCTION public.exports_to_expire()
  RETURNS TABLE (export_id uuid, shop_id uuid, object_key text, status text)
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_retention int;
  BEGIN
    SELECT (c.value #>> '{}')::int INTO v_retention
      FROM public.platform_config AS c
     WHERE c.key = 'exportRetentionDays';
    IF v_retention IS NULL OR v_retention < 1 THEN
      RAISE EXCEPTION 'exports_to_expire: exportRetentionDays di platform_config mancante o non valido'
        USING ERRCODE = '22023';
    END IF;
    RETURN QUERY
      SELECT e.id, e.shop_id, e.object_key, e.status
        FROM public.exports AS e
        JOIN public.shops AS s ON s.id = e.shop_id
       WHERE e.status <> 'expired'
         AND NOT (s.is_test AND s.purge_requested_at IS NOT NULL)
         AND (e.created_at < now() - make_interval(days => v_retention)
              OR (e.status IN ('queued', 'running') AND e.created_at < now() - interval '1 day'))
       ORDER BY e.created_at, e.id;
  END
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.exports_to_expire() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.exports_to_expire() TO app_worker;
--> statement-breakpoint

-- shops_to_purge: sostituita (CREATE OR REPLACE, stesse colonne e proprietà della migrazione 0036) perché
-- has_active_export legga davvero exports: vero solo con un'esportazione queued o running creata nell'ultimo giorno,
-- così un'esportazione rimasta bloccata da un lavoro perso rinvia la cancellazione al più di un giorno (decisione 2).
-- Il resto è invariato: giorni di calendario di Roma, prenotazione atomica dell'avviso, mai i negozi is_test.
CREATE OR REPLACE FUNCTION public.shops_to_purge(p_notice_days int)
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
             EXISTS (
               SELECT 1
                 FROM public.exports AS e
                WHERE e.shop_id = r.id
                  AND e.status IN ('queued', 'running')
                  AND e.created_at > now() - interval '1 day')
        FROM reserved AS r
       ORDER BY r.id;

    -- I negozi da cancellare, avvisati da almeno p_notice_days giorni di calendario.
    RETURN QUERY
      SELECT s.id,
             s.closed_at,
             GREATEST((s.closed_at AT TIME ZONE 'Europe/Rome')::date + v_retention + 1,
                      (s.purge_notice_sent_at AT TIME ZONE 'Europe/Rome')::date + p_notice_days),
             false,
             EXISTS (
               SELECT 1
                 FROM public.exports AS e
                WHERE e.shop_id = s.id
                  AND e.status IN ('queued', 'running')
                  AND e.created_at > now() - interval '1 day')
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

-- audit_redact_old_ips: azzera l'IP (solo ip, non user_agent) delle righe di audit_log, di negozio e di piattaforma,
-- più vecchie di p_days giorni, confrontando con now() del database (OPS-023; 00 §5). p_days nullo o minore di 90 →
-- 22023. Restituisce il numero di righe aggiornate. Esente dal registro (src/config/audit-exempt.ts).
CREATE FUNCTION public.audit_redact_old_ips(p_days int)
  RETURNS integer
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_count integer;
  BEGIN
    IF p_days IS NULL OR p_days < 90 THEN
      RAISE EXCEPTION 'audit_redact_old_ips: p_days deve essere almeno 90' USING ERRCODE = '22023';
    END IF;
    UPDATE public.audit_log AS a
       SET ip = NULL
     WHERE a.ip IS NOT NULL
       AND a.created_at < now() - make_interval(days => p_days);
    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN v_count;
  END
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.audit_redact_old_ips(int) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.audit_redact_old_ips(int) TO app_worker;
--> statement-breakpoint

-- admin_platform_audit: il registro di piattaforma del pannello (righe con shop_id NULL; 08 OPS-022, 07 §Letture;
-- decisioni 2 e 13), dalla più recente (created_at DESC, id DESC), con l'email dell'utente autore (NULL se non esiste
-- più). Filtri in p_filters: action (uguale), user (id esatto oppure email senza distinzione di maiuscole), from e to
-- ('AAAA-MM-GG', giorni di Roma compresi). Una chiave sconosciuta, un valore che non è testo, una data non valida,
-- p_limit fuori da 1–200 o p_offset negativo → 22023. Solo dentro withUser di un amministratore attivo e senza contesto
-- di negozio, altrimenti 42501.
CREATE FUNCTION public.admin_platform_audit(p_filters jsonb, p_limit int, p_offset int)
  RETURNS TABLE (
    id uuid, created_at timestamptz, actor_type text, actor_user_id text, actor_email text, action text,
    object_type text, object_id text, before jsonb, after jsonb, ip inet, user_agent text)
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_filters jsonb := coalesce(p_filters, '{}'::jsonb);
    v_key text;
    v_action text;
    v_user text;
    v_from date;
    v_to date;
  BEGIN
    IF public.app_shop_id() IS NOT NULL OR NOT coalesce(public.is_platform_admin(public.app_user_id()), false) THEN
      RAISE EXCEPTION 'admin_platform_audit: serve un amministratore della piattaforma, senza contesto di negozio'
        USING ERRCODE = '42501';
    END IF;
    IF jsonb_typeof(v_filters) <> 'object' THEN
      RAISE EXCEPTION 'admin_platform_audit: i filtri devono essere un oggetto' USING ERRCODE = '22023';
    END IF;
    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 200 THEN
      RAISE EXCEPTION 'admin_platform_audit: p_limit deve stare fra 1 e 200' USING ERRCODE = '22023';
    END IF;
    IF p_offset IS NULL OR p_offset < 0 THEN
      RAISE EXCEPTION 'admin_platform_audit: p_offset non può essere negativo' USING ERRCODE = '22023';
    END IF;
    FOR v_key IN SELECT jsonb_object_keys(v_filters) LOOP
      IF v_key NOT IN ('action', 'user', 'from', 'to') THEN
        RAISE EXCEPTION 'admin_platform_audit: filtro sconosciuto' USING ERRCODE = '22023';
      END IF;
      IF jsonb_typeof(v_filters -> v_key) <> 'string' THEN
        RAISE EXCEPTION 'admin_platform_audit: i valori dei filtri devono essere testo' USING ERRCODE = '22023';
      END IF;
    END LOOP;
    v_action := v_filters ->> 'action';
    v_user := v_filters ->> 'user';
    BEGIN
      IF v_filters ? 'from' THEN
        IF (v_filters ->> 'from') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
          RAISE EXCEPTION 'formato' USING ERRCODE = '22007';
        END IF;
        v_from := (v_filters ->> 'from')::date;
      END IF;
      IF v_filters ? 'to' THEN
        IF (v_filters ->> 'to') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
          RAISE EXCEPTION 'formato' USING ERRCODE = '22007';
        END IF;
        v_to := (v_filters ->> 'to')::date;
      END IF;
    EXCEPTION
      WHEN data_exception THEN
        RAISE EXCEPTION 'admin_platform_audit: data non valida (AAAA-MM-GG)' USING ERRCODE = '22023';
    END;

    RETURN QUERY
      SELECT a.id, a.created_at, a.actor_type, a.actor_user_id, u."email", a.action, a.object_type, a.object_id,
             a.before, a.after, a.ip, a.user_agent
        FROM public.audit_log AS a
        LEFT JOIN public."user" AS u ON u."id" = a.actor_user_id
       WHERE a.shop_id IS NULL
         AND (v_action IS NULL OR a.action = v_action)
         AND (v_user IS NULL OR a.actor_user_id = v_user OR lower(u."email") = lower(v_user))
         AND (v_from IS NULL OR a.created_at >= (v_from::timestamp AT TIME ZONE 'Europe/Rome'))
         AND (v_to IS NULL OR a.created_at < ((v_to + 1)::timestamp AT TIME ZONE 'Europe/Rome'))
       ORDER BY a.created_at DESC, a.id DESC
       LIMIT p_limit
      OFFSET p_offset;
  END
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.admin_platform_audit(jsonb, int, int) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.admin_platform_audit(jsonb, int, int) TO app_user;
