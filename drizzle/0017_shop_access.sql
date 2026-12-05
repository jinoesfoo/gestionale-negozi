-- Funzioni di piattaforma dell'accesso al gestionale (02 §Funzioni di piattaforma e NEG-006; 03 §requireShopAccess,
-- passi 2 e 3; 07 ADM-013; ACC-T05, nota (4) del piano). Nessuna tabella nuova: fixture ed elenco consentito non
-- cambiano.

-- shops_for_user: i negozi dell'utente del contesto (app_user_id()), per requireShopAccess e per il selettore /n. Le
-- sole membership attive, unite a shops, compresi il ruolo operator (in fase 0 lo scartano i chiamanti) e i negozi
-- closed (servono al rimando alla pagina di chiusura), in ordine di nome e poi di sottodominio. Solo senza contesto di
-- negozio, come la policy own_memberships: dentro una withShop non si vedono gli altri negozi dell'utente. SECURITY
-- DEFINER di app_owner, search_path fisso, eseguibile solo da app_user (U).
CREATE FUNCTION public.shops_for_user()
  RETURNS TABLE (shop_id uuid, name text, subdomain text, role text, status text)
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT s.id, s.name, s.subdomain, m.role, s.status
      FROM public.memberships AS m
      JOIN public.shops AS s ON s.id = m.shop_id
     WHERE m.user_id = public.app_user_id()
       AND m.active
       AND public.app_shop_id() IS NULL
     ORDER BY s.name, s.subdomain
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.shops_for_user() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.shops_for_user() TO app_user;
--> statement-breakpoint

-- shop_touch_activity: scrive shops.last_activity_at = now() (ADM-013), al più una volta al minuto, solo per un membro
-- attivo (di qualunque ruolo) dell'utente del contesto e solo senza contesto di negozio. Con la riga del negozio
-- bloccata da un'altra transazione (per esempio il Checkout di BIL) il tocco si salta invece di aspettare (SKIP
-- LOCKED). Scrittura di servizio esente dal registro (OPS-020, src/config/audit-exempt.ts). SECURITY DEFINER di
-- app_owner, search_path fisso, eseguibile solo da app_user (U).
CREATE FUNCTION public.shop_touch_activity(p_shop_id uuid)
  RETURNS void
  LANGUAGE sql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    UPDATE public.shops
       SET last_activity_at = now()
     WHERE id = (
       SELECT s.id
         FROM public.shops AS s
        WHERE s.id = p_shop_id
          AND public.app_shop_id() IS NULL
          AND (s.last_activity_at IS NULL OR s.last_activity_at < now() - interval '1 minute')
          AND EXISTS (
            SELECT 1
              FROM public.memberships AS m
             WHERE m.shop_id = p_shop_id
               AND m.user_id = public.app_user_id()
               AND m.active
          )
        FOR NO KEY UPDATE SKIP LOCKED
     )
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.shop_touch_activity(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.shop_touch_activity(uuid) TO app_user;
