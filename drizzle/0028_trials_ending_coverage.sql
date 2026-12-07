-- trials_ending senza le prove già coperte (04 MOD-008; 02 trials_ending; MOD-T02, nota (2) del piano, dalla
-- revisione). Sostituisce la funzione della migrazione 0027 con le stesse proprietà: proprietario app_owner, SECURITY
-- DEFINER, search_path fisso, EXECUTE solo ad app_worker (W). Le due migrazioni sono dello stesso compito: la 0028 esiste
-- perché i database di sviluppo avevano già applicato la 0027, che il migratore non riapplica.
-- In più rispetto alla 0027: una prova non si prenota se il negozio ha un'altra riga dello stesso modulo con origine
-- diversa da trial (plan, purchase o gift) che comincia entro la fine della prova e non finisce prima. Il modulo resta
-- attivo dopo la prova, e il promemoria («se non lo attivi, il modulo si disattiva») direbbe il falso. La prova esclusa
-- resta non prenotata: se la copertura finisce prima della prova (acquisto annullato), il giro successivo la prende.
CREATE OR REPLACE FUNCTION public.trials_ending(p_days int)
  RETURNS TABLE (shop_id uuid, module_code text, ends_at timestamptz)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    #variable_conflict use_column
    BEGIN
      IF p_days IS NULL OR p_days < 1 THEN
        RAISE EXCEPTION 'trials_ending: p_days deve essere almeno 1' USING ERRCODE = '22023';
      END IF;
      RETURN QUERY
        WITH reserved AS (
          UPDATE public.shop_modules AS m
             SET trial_reminder_sent_at = now()
            FROM public.shops AS s
           WHERE s.id = m.shop_id
             AND m.source = 'trial'
             AND m.trial_reminder_sent_at IS NULL
             AND m.ends_at > now()
             AND m.ends_at <= now() + make_interval(days => p_days)
             AND s.status <> 'closed'
             AND NOT (s.is_test AND s.purge_requested_at IS NOT NULL)
             AND NOT EXISTS (
               SELECT 1
                 FROM public.shop_modules AS c
                WHERE c.shop_id = m.shop_id
                  AND c.module_code = m.module_code
                  AND c.source <> 'trial'
                  AND c.starts_at <= m.ends_at
                  AND (c.ends_at IS NULL OR c.ends_at > m.ends_at)
             )
          RETURNING m.shop_id, m.module_code, m.ends_at
        )
        SELECT r.shop_id, r.module_code, r.ends_at FROM reserved AS r;
    END;
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.trials_ending(int) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.trials_ending(int) TO app_worker;
