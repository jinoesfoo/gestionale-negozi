-- shops_close_inactive_trials in giorni di calendario di Roma (ADM-013; correzione della revisione di ADM-T03,
-- 18/12/2026, punto 1; precisazione nella riga della funzione in 02). Nella 0040 le soglie erano in ore esatte
-- (now() - interval): il giro delle 8:00 parte ogni giorno con qualche secondo di scarto, quindi un giro partito un
-- attimo prima dell'ora dell'avviso, e ogni giro dopo il passaggio all'ora legale (167 ore), chiudeva il negozio
-- l'ottavo giorno invece del settimo. Ora, con oggi = il giorno di Roma di now():
-- - avviso se il giorno di Roma dell'ultima attività è al più oggi − (p_days − 7);
-- - chiusura se quel giorno è al più oggi − p_days e il giorno di Roma dell'avviso è al più oggi − 7;
-- - l'azzeramento confronta ancora gli istanti (un'attività più recente dell'avviso lo azzera).
-- Il resto non cambia: negozi considerati, righe di registro, ordine dei passi, errore 22023 per p_days nullo o minore
-- di 30. La 0040 è già applicata nei database locali, quindi la funzione si sostituisce qui con la stessa firma
-- (CREATE OR REPLACE tiene proprietario e permessi: EXECUTE al solo app_worker).
CREATE OR REPLACE FUNCTION public.shops_close_inactive_trials(p_days int)
  RETURNS TABLE (shop_id uuid, action text)
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_today date := (now() AT TIME ZONE 'Europe/Rome')::date;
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
           AND (s.trial_inactivity_warned_at AT TIME ZONE 'Europe/Rome')::date <= v_today - 7
           AND (GREATEST(s.created_at, s.last_activity_at, s.reopened_at) AT TIME ZONE 'Europe/Rome')::date
               <= v_today - p_days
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
           AND (GREATEST(s.created_at, s.last_activity_at, s.reopened_at) AT TIME ZONE 'Europe/Rome')::date
               <= v_today - (p_days - 7)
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
