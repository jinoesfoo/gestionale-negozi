-- Permessi della tabella dei link di registrazione della passkey e funzioni di piattaforma del pannello (07 §Area e
-- accesso, ADM-001, ADM-003, ADM-011; 02 §Funzioni di piattaforma, NEG-006, NEG-012; 03 §Tabelle; ADM-T01, nota (4)
-- del piano; 00 R-DATI-4). La tabella nasce nella migrazione generata 0020, applicata nella stessa transazione: nessun
-- momento la vede con i permessi predefiniti di roles.sql.tpl. Tutte le funzioni sono SECURITY DEFINER di app_owner,
-- con search_path fisso, ed eseguibili solo da app_user (U).

-- admin_enrollment_tokens: nessun permesso ai ruoli di runtime, come platform_admins. Scrive il proprietario
-- (admin:grant e admin:revoke); app_user consuma un link solo con admin_enrollment_claim.
REVOKE ALL ON public.admin_enrollment_tokens FROM app_user, app_worker;
--> statement-breakpoint

-- platform_admin_since: la data di nomina (created_at) dell'amministratore attivo, NULL per una riga inattiva o
-- mancante. requireAdmin e la variante amministratore di ACC-008 la confrontano con la data di creazione della passkey
-- della sessione: NULL vale come non amministratore.
CREATE FUNCTION public.platform_admin_since(p_user_id text)
  RETURNS timestamptz
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT a.created_at FROM public.platform_admins AS a WHERE a.user_id = p_user_id AND a.active
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.platform_admin_since(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.platform_admin_since(text) TO app_user;
--> statement-breakpoint

-- admin_enrollment_claim: consuma il link valido (non usato, non scaduto) con questo hash del token, scrivendo
-- used_at = now(), e ne restituisce l'utente; NULL altrimenti. È un UPDATE semplice, come invitation_claim: con
-- richieste simultanee la seconda aspetta il blocco della riga e, dopo il commit della prima, non la prende più (READ
-- COMMITTED). Solo senza contesto di negozio. Scrittura di servizio esente dal registro (OPS-020,
-- src/config/audit-exempt.ts).
CREATE FUNCTION public.admin_enrollment_claim(p_hash text)
  RETURNS text
  LANGUAGE sql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    UPDATE public.admin_enrollment_tokens AS t
       SET used_at = now()
     WHERE t.token_hash = p_hash
       AND t.used_at IS NULL
       AND t.expires_at > now()
       AND public.app_shop_id() IS NULL
    RETURNING t.user_id
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.admin_enrollment_claim(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.admin_enrollment_claim(text) TO app_user;
--> statement-breakpoint

-- admin_create_shop, definitiva (la versione provvisoria di NEG-T02 stava solo nella preparazione dei test): con lo
-- stesso nome e la stessa firma, CREATE OR REPLACE. Crea il negozio in stato trial (il DEFAULT della tabella) con i
-- dati passati, controllati dai vincoli di shops, e ne restituisce l'id. Solo un amministratore attivo
-- (is_platform_admin(app_user_id())) e solo senza contesto di negozio: altrimenti insufficient_privilege (42501), con
-- un messaggio senza valori. La riga di registro shop_created la scrive chi chiama, nella stessa transazione
-- (withNewShop).
CREATE OR REPLACE FUNCTION public.admin_create_shop(
    p_name text, p_subdomain text, p_legal_name text, p_vat_number text, p_tax_code text,
    p_sdi_code text, p_pec text, p_address jsonb, p_is_test boolean)
  RETURNS uuid
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_id uuid;
BEGIN
  IF public.app_shop_id() IS NOT NULL OR NOT public.is_platform_admin(public.app_user_id()) THEN
    RAISE EXCEPTION USING
      ERRCODE = 'insufficient_privilege',
      MESSAGE = 'admin_create_shop: serve un amministratore della piattaforma, senza contesto di negozio.';
  END IF;
  INSERT INTO public.shops (name, subdomain, legal_name, vat_number, tax_code, sdi_code, pec, address, is_test)
  VALUES (p_name, p_subdomain, p_legal_name, p_vat_number, p_tax_code, p_sdi_code, p_pec, p_address,
          coalesce(p_is_test, false))
  RETURNING id INTO v_id;
  RETURN v_id;
END
$fn$;
--> statement-breakpoint
COMMENT ON FUNCTION public.admin_create_shop(text, text, text, text, text, text, text, jsonb, boolean) IS NULL;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.admin_create_shop(text, text, text, text, text, text, text, jsonb, boolean)
  FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.admin_create_shop(text, text, text, text, text, text, text, jsonb, boolean)
  TO app_user;
