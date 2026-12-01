-- Permessi e trigger delle tabelle dei plugin twoFactor e passkey (03 §Tabelle e §Better Auth; ACC-T03; 00 R-DATI-4:
-- REVOKE ALL prima dei GRANT, per entrambi i ruoli). Le tabelle nascono nella migrazione generata 0011, applicata nella
-- stessa transazione: nessun momento le vede con i permessi predefiniti di roles.sql.tpl. I nomi delle tabelle e delle
-- colonne di Better Auth sono in camelCase, tra virgolette (00 §6).

-- twoFactor e passkey: per intero ad app_user; nessun permesso ad app_worker (la pulizia delle righe non verificate di
-- twoFactor passa da two_factor_purge_unverified(), ACC-T04). Niente RLS: contengono dati dell'utente, non del negozio.
REVOKE ALL ON public."twoFactor", public."passkey" FROM app_user, app_worker;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public."twoFactor", public."passkey" TO app_user;
--> statement-breakpoint

-- pending_since (colonna del progetto, che Better Auth non conosce) torna ad adesso a ogni inserimento e a ogni cambio
-- del segreto: /two-factor/enable su una riga non verificata già esistente ne sovrascrive il segreto, e i 15 minuti
-- della pulizia delle righe non verificate (ACC-008) si contano da lì. Funzione del trigger senza SECURITY DEFINER:
-- gira con i permessi di chi scrive la riga.
CREATE FUNCTION public.two_factor_pending_since()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
  AS $$
    BEGIN
      NEW."pending_since" := now();
      RETURN NEW;
    END
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.two_factor_pending_since() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER two_factor_pending_since
  BEFORE INSERT OR UPDATE OF "secret" ON public."twoFactor"
  FOR EACH ROW
  EXECUTE FUNCTION public.two_factor_pending_since();
