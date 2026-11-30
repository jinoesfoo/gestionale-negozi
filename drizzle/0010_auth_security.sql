-- Permessi, RLS e funzioni delle tabelle dell'accesso (03 §Tabelle e §Better Auth; 02 §Policy standard, NEG-003,
-- NEG-012, §Funzioni di piattaforma; ACC-T01; 00 R-DATI-4: REVOKE ALL prima dei GRANT, per entrambi i ruoli). Le tabelle
-- nascono nella migrazione generata 0009, applicata nella stessa transazione (nota (19) di FON-T10 in 01): nessun
-- momento le vede con i permessi predefiniti di roles.sql.tpl (SELECT, INSERT, UPDATE e DELETE ad app_user e
-- app_worker). I nomi delle tabelle di Better Auth sono singolari e in camelCase, tra virgolette (00 §6).

-- Tabelle di Better Auth: per intero ad app_user; ad app_worker solo id, nome ed email degli utenti (avvisi ai titolari
-- ed esportazione dei membri). Niente RLS: contengono dati dell'utente, non del negozio.
REVOKE ALL ON public."user", public."session", public."account", public."verification", public."rateLimit"
  FROM app_user, app_worker;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE
  ON public."user", public."session", public."account", public."verification", public."rateLimit"
  TO app_user;
--> statement-breakpoint
GRANT SELECT ("id", "name", "email") ON public."user" TO app_worker;
--> statement-breakpoint

-- Contatori dell'accesso: per intero ad app_user; app_worker legge e cancella i soli fallimenti (pulizia di
-- auth.cleanupLoginFailures).
REVOKE ALL ON public.known_logins, public.login_failures FROM app_user, app_worker;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.known_logins, public.login_failures TO app_user;
--> statement-breakpoint
GRANT SELECT, DELETE ON public.login_failures TO app_worker;
--> statement-breakpoint

-- Amministratori della piattaforma: nessun permesso diretto; si leggono con is_platform_admin.
REVOKE ALL ON public.platform_admins FROM app_user, app_worker;
--> statement-breakpoint

-- Membership: tabella di negozio con la policy standard, più own_memberships, di sola lettura e valida solo senza
-- contesto di negozio (withUser): dentro withShop(A) non si vedono le membership dell'utente in altri negozi. Le policy
-- permissive si sommano.
REVOKE ALL ON public.memberships FROM app_user, app_worker;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.memberships TO app_user, app_worker;
--> statement-breakpoint
ALTER TABLE public.memberships ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.memberships FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY shop_isolation ON public.memberships
  USING (shop_id = public.app_shop_id())
  WITH CHECK (shop_id = public.app_shop_id());
--> statement-breakpoint
CREATE POLICY own_memberships ON public.memberships
  FOR SELECT
  USING (user_id = public.app_user_id() AND public.app_shop_id() IS NULL);
--> statement-breakpoint

-- is_platform_admin: vero se l'utente è un amministratore attivo della piattaforma. SECURITY DEFINER di app_owner,
-- search_path fisso, eseguibile solo da app_user (U, 02 §Funzioni di piattaforma).
CREATE FUNCTION public.is_platform_admin(p_user_id text)
  RETURNS boolean
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.platform_admins AS a WHERE a.user_id = p_user_id AND a.active
    )
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.is_platform_admin(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.is_platform_admin(text) TO app_user;
