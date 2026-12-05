-- Permessi, RLS e funzioni di piattaforma degli inviti e delle accettazioni delle condizioni (03 ACC-020, ACC-021,
-- §Plugin `invites`, r. 169-177; 08 OPS-048; 02 §Policy standard, NEG-003, NEG-006, NEG-012, §Funzioni di piattaforma;
-- ACC-T06, punto (2)(b) del piano; 00 R-DATI-4: REVOKE ALL prima dei GRANT, per entrambi i ruoli). Le tabelle nascono
-- nella migrazione generata 0018, applicata nella stessa transazione (nota (19) di FON-T10 in 01): nessun momento le vede
-- con i permessi predefiniti di roles.sql.tpl (SELECT, INSERT, UPDATE e DELETE ad app_user e app_worker).

-- invitations: tabella di negozio con la policy standard, come memberships; per intero ai due ruoli (02 §Tabelle). Le
-- letture senza contesto di negozio (la pagina dell'invito e invites/accept, che conoscono solo il token) passano dalle
-- due funzioni qui sotto.
REVOKE ALL ON public.invitations FROM app_user, app_worker;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.invitations TO app_user, app_worker;
--> statement-breakpoint
ALTER TABLE public.invitations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.invitations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY shop_isolation ON public.invitations
  USING (shop_id = public.app_shop_id())
  WITH CHECK (shop_id = public.app_shop_id());
--> statement-breakpoint

-- terms_acceptances (OPS-048): app_user legge e inserisce con le sole colonne del permesso (id e accepted_at vengono dai
-- DEFAULT, come exports), non aggiorna né cancella; app_worker legge (esportazione dei dati del negozio).
REVOKE ALL ON public.terms_acceptances FROM app_user, app_worker;
--> statement-breakpoint
GRANT SELECT ON public.terms_acceptances TO app_user, app_worker;
--> statement-breakpoint
GRANT INSERT (shop_id, user_id, version, clauses, ip) ON public.terms_acceptances TO app_user;
--> statement-breakpoint
ALTER TABLE public.terms_acceptances ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.terms_acceptances FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY shop_isolation ON public.terms_acceptances
  USING (shop_id = public.app_shop_id())
  WITH CHECK (shop_id = public.app_shop_id());
--> statement-breakpoint

-- invitation_lookup: l'invito valido con questo hash del token (SHA-256 esadecimale, mai il token), per la pagina
-- dell'invito e il primo passo di invites/accept. Valido: non accettato, non scaduto e di un negozio non closed (piano
-- (8)(c)); claimed_at non conta (un invito in fase di accettazione si vede ancora). Sola lettura, solo senza contesto
-- di negozio, come shops_for_user. SECURITY DEFINER di app_owner (BYPASSRLS), search_path fisso, eseguibile solo da
-- app_user (U).
CREATE FUNCTION public.invitation_lookup(p_hash text)
  RETURNS TABLE (invitation_id uuid, shop_id uuid, shop_name text, subdomain text, email text, role text)
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT i.id, i.shop_id, s.name, s.subdomain, i.email, i.role
      FROM public.invitations AS i
      JOIN public.shops AS s ON s.id = i.shop_id
     WHERE i.token_hash = p_hash
       AND i.accepted_at IS NULL
       AND i.expires_at > now()
       AND s.status <> 'closed'
       AND public.app_shop_id() IS NULL
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.invitation_lookup(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.invitation_lookup(text) TO app_user;
--> statement-breakpoint

-- invitation_claim: la riserva atomica dell'invito (03 r. 174): scrive claimed_at = now() su un invito valido non
-- riservato, o riservato da più di 10 minuti (un'accettazione interrotta), e ne restituisce la riga; nessuna riga
-- altrimenti. È un UPDATE semplice: con richieste simultanee la seconda aspetta il blocco della riga e, dopo il commit
-- della prima, rivaluta le condizioni sulla riga nuova (READ COMMITTED) e non la prende (piano, nota (d) della fase
-- test). Solo senza contesto di negozio. Scrittura di servizio esente dal registro (OPS-020, src/config/audit-exempt.ts):
-- la riga di registro la scrive l'accettazione completata. SECURITY DEFINER di app_owner, search_path fisso, eseguibile
-- solo da app_user (U).
CREATE FUNCTION public.invitation_claim(p_hash text)
  RETURNS TABLE (invitation_id uuid, shop_id uuid, subdomain text, email text, role text)
  LANGUAGE sql
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    UPDATE public.invitations AS i
       SET claimed_at = now()
      FROM public.shops AS s
     WHERE s.id = i.shop_id
       AND i.token_hash = p_hash
       AND i.accepted_at IS NULL
       AND i.expires_at > now()
       AND (i.claimed_at IS NULL OR i.claimed_at < now() - interval '10 minutes')
       AND s.status <> 'closed'
       AND public.app_shop_id() IS NULL
    RETURNING i.id, i.shop_id, s.subdomain, i.email, i.role
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.invitation_claim(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.invitation_claim(text) TO app_user;
