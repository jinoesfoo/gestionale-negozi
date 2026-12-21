-- Permessi del contatore two_factor_failures e funzione di piattaforma two_factor_purge_unverified (03 §Tabelle e
-- §Better Auth, ACC-004 e ACC-008; 02 §Funzioni di piattaforma e NEG-012; ACC-T04, note (6) e (7) del piano; 00
-- R-DATI-4: REVOKE ALL prima dei GRANT, per entrambi i ruoli). La tabella nasce nella migrazione generata 0014,
-- applicata nella stessa transazione (nota (19) di FON-T10 in 01): nessun momento la vede con i permessi predefiniti di
-- roles.sql.tpl (SELECT, INSERT, UPDATE e DELETE ad app_user e app_worker). I nomi delle tabelle e delle colonne di
-- Better Auth sono in camelCase, tra virgolette (00 §6).

-- two_factor_failures: per intero ad app_user (riserva del tentativo, avviso e cancellazione negli hook di
-- sessionPolicy); app_worker legge e cancella le righe vecchie (pulizia di auth.cleanupLoginFailures). Niente RLS:
-- tabella di piattaforma, senza shop_id.
REVOKE ALL ON public.two_factor_failures FROM app_user, app_worker;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.two_factor_failures TO app_user;
--> statement-breakpoint
GRANT SELECT, DELETE ON public.two_factor_failures TO app_worker;
--> statement-breakpoint

-- two_factor_purge_unverified: cancella le righe di twoFactor non verificate con pending_since più vecchia di 15 minuti
-- (attivazione del TOTP iniziata e non conclusa, ACC-008) e restituisce quante. Il worker non ha permessi diretti su
-- twoFactor, e la funzione cancella solo le righe con "verified" = false, mai con IS NOT TRUE: Better Auth 1.7.29 tratta
-- NULL come verificato (la colonna ha DEFAULT true senza NOT NULL), così un errore del worker non può togliere un TOTP
-- attivo. Scrittura di servizio esente dal registro (OPS-020). SECURITY DEFINER di app_owner, search_path fisso,
-- eseguibile solo da app_worker (W, 02 §Funzioni di piattaforma).
CREATE FUNCTION public.two_factor_purge_unverified()
  RETURNS integer
  LANGUAGE sql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    WITH purged AS (
      DELETE FROM public."twoFactor" AS t
       WHERE t."verified" = false
         AND t."pending_since" < now() - interval '15 minutes'
      RETURNING 1
    )
    SELECT count(*)::integer FROM purged
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.two_factor_purge_unverified() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.two_factor_purge_unverified() TO app_worker;
