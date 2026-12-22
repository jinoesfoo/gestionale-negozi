-- OPS-T08, piano rivisto dopo la prima revisione (08, 22/12/2026, R3; 02 shops_to_purge). shops_to_purge sostituita
-- (CREATE OR REPLACE, stesse colonne, proprietà e permessi delle migrazioni 0036 e 0043): has_active_export conta solo
-- le esportazioni chieste entro il giorno della cancellazione (created_at prima della mezzanotte di Roma che chiude
-- purge_on). Così chi chiede un'esportazione ogni notte non rinvia la cancellazione per sempre: il rinvio vale per le
-- richieste fatte fino al giorno promesso dall'avviso («fino a prima delle 3:00 del …») e dura al più due giorni. Il
-- resto è invariato: queued o running dell'ultimo giorno, giorni di calendario di Roma, prenotazione atomica
-- dell'avviso, mai i negozi is_test.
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
      ),
      days AS (
        SELECT r.id,
               r.closed_at,
               GREATEST((r.closed_at AT TIME ZONE 'Europe/Rome')::date + v_retention + 1,
                        v_today + p_notice_days) AS day
          FROM reserved AS r
      )
      SELECT d.id,
             d.closed_at,
             d.day,
             true,
             EXISTS (
               SELECT 1
                 FROM public.exports AS e
                WHERE e.shop_id = d.id
                  AND e.status IN ('queued', 'running')
                  AND e.created_at > now() - interval '1 day'
                  AND e.created_at < ((d.day + 1)::timestamp AT TIME ZONE 'Europe/Rome'))
        FROM days AS d
       ORDER BY d.id;

    -- I negozi da cancellare, avvisati da almeno p_notice_days giorni di calendario.
    RETURN QUERY
      WITH days AS (
        SELECT s.id,
               s.closed_at,
               GREATEST((s.closed_at AT TIME ZONE 'Europe/Rome')::date + v_retention + 1,
                        (s.purge_notice_sent_at AT TIME ZONE 'Europe/Rome')::date + p_notice_days) AS day
          FROM public.shops AS s
         WHERE s.status = 'closed'
           AND NOT s.is_test
           AND s.closed_at IS NOT NULL
           AND s.purge_notice_sent_at IS NOT NULL
           AND s.closed_at < now() - make_interval(days => v_retention)
      )
      SELECT d.id,
             d.closed_at,
             d.day,
             false,
             EXISTS (
               SELECT 1
                 FROM public.exports AS e
                WHERE e.shop_id = d.id
                  AND e.status IN ('queued', 'running')
                  AND e.created_at > now() - interval '1 day'
                  AND e.created_at < ((d.day + 1)::timestamp AT TIME ZONE 'Europe/Rome'))
        FROM days AS d
       WHERE d.day <= v_today
       ORDER BY d.id;
  END
  $$;
