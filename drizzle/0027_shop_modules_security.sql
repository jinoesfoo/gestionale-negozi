-- Permessi, RLS e funzione di piattaforma dei moduli per negozio (04 §Tabella `shop_modules`, MOD-007, MOD-008,
-- MOD-009; 02 §Policy standard, NEG-012, §Funzioni di piattaforma; 00 R-DATI-4 e R-DATI-5; MOD-T02, nota (2) del piano).
-- La tabella nasce nella migrazione generata 0026, applicata nella stessa transazione: nessun momento la vede con i
-- permessi predefiniti di roles.sql.tpl.

-- shop_modules: tabella di negozio con la policy standard. app_user e app_worker la leggono e basta: le righe le
-- scrivono solo le funzioni di piattaforma (billing_sync_modules, admin_grant_module, admin_revoke_module e, per la sola
-- prenotazione del promemoria, trials_ending).
REVOKE ALL ON public.shop_modules FROM app_user, app_worker;
--> statement-breakpoint
GRANT SELECT ON public.shop_modules TO app_user, app_worker;
--> statement-breakpoint
ALTER TABLE public.shop_modules ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.shop_modules FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY shop_isolation ON public.shop_modules
  USING (shop_id = public.app_shop_id())
  WITH CHECK (shop_id = public.app_shop_id());
--> statement-breakpoint

-- trials_ending: le prove (source = 'trial') non ancora prenotate che finiscono fra adesso e p_days giorni, dei negozi
-- non closed (in closed nessun modulo è attivo, MOD-006), esclusi i negozi is_test con purge_requested_at (02 §Funzioni
-- di piattaforma). Le prenota in modo atomico con un solo UPDATE … WHERE trial_reminder_sent_at IS NULL … RETURNING:
-- con chiamate simultanee la seconda aspetta il blocco della riga e, dopo il commit della prima, rivaluta le condizioni
-- sulla riga nuova e non la prende (READ COMMITTED), così ogni promemoria parte una sola volta (MOD-008). p_days nullo o
-- minore di 1 è rifiutato, con un messaggio senza valori. Il tempo è now() del database (00 §5). Scrittura di servizio
-- esente dal registro (08 OPS-020, src/config/audit-exempt.ts). SECURITY DEFINER di app_owner (BYPASSRLS: il worker la
-- chiama senza contesto di negozio), search_path fisso, eseguibile solo da app_worker (W).
CREATE FUNCTION public.trials_ending(p_days int)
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
          RETURNING m.shop_id, m.module_code, m.ends_at
        )
        SELECT r.shop_id, r.module_code, r.ends_at FROM reserved AS r;
    END;
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.trials_ending(int) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.trials_ending(int) TO app_worker;
