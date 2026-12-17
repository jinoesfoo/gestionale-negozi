ALTER TABLE "sdi_invoices" ADD COLUMN "files_saved_at" timestamp with time zone;--> statement-breakpoint

-- Il salvataggio di PDF e XML dei documenti nell'archivio della piattaforma (05, piano rivisto di BIL-T11, R4 e R5;
-- 02, riga di sdi_invoices_without_files). files_saved_at la scrive invoicing.pollStatus, nella transazione del negozio
-- della riga, con il permesso per colonna di app_worker; il trigger la lascia scrivere una sola volta, da NULL a un
-- valore, anche al proprietario.
GRANT UPDATE (files_saved_at) ON public.sdi_invoices TO app_worker;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.sdi_invoices_append_only_guard()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = public, pg_temp
  AS $$
  BEGIN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'sdi_invoices: le righe non si cancellano (R-DATI-9)' USING ERRCODE = '55000';
    END IF;
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.shop_id IS DISTINCT FROM OLD.shop_id
       OR NEW.stripe_invoice_id IS DISTINCT FROM OLD.stripe_invoice_id
       OR NEW.kind IS DISTINCT FROM OLD.kind
       OR NEW.refund_id IS DISTINCT FROM OLD.refund_id
       OR NEW.amount_cents IS DISTINCT FROM OLD.amount_cents
       OR NEW.bollo_cents IS DISTINCT FROM OLD.bollo_cents
       OR NEW.document_number IS DISTINCT FROM OLD.document_number
       OR NEW.document_date IS DISTINCT FROM OLD.document_date
       OR NEW.stripe_invoice_number IS DISTINCT FROM OLD.stripe_invoice_number
       OR NEW.lines IS DISTINCT FROM OLD.lines THEN
      RAISE EXCEPTION 'sdi_invoices: i dati del documento non cambiano dopo l''inserimento (R-DATI-9)'
        USING ERRCODE = '55000';
    END IF;
    IF OLD.provider_id IS NOT NULL AND NEW.provider_id IS DISTINCT FROM OLD.provider_id THEN
      RAISE EXCEPTION 'sdi_invoices: provider_id si scrive una volta sola (R-DATI-9)' USING ERRCODE = '55000';
    END IF;
    IF OLD.files_saved_at IS NOT NULL AND NEW.files_saved_at IS DISTINCT FROM OLD.files_saved_at THEN
      RAISE EXCEPTION 'sdi_invoices: files_saved_at si scrive una volta sola (R-DATI-9)' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
  END
  $$;
--> statement-breakpoint

-- sdi_invoices_without_files: le righe sent e accepted senza files_saved_at dei negozi non is_test, emesse (issued_at)
-- da più di p_days giorni (0: tutte, anche senza issued_at), con i dati del salvataggio. La usano invoicing.pollStatus
-- (0) e la segnalazione giornaliera di billing.events.retry (1). p_days nullo o negativo → 22023. W.
CREATE FUNCTION public.sdi_invoices_without_files(p_days int)
  RETURNS TABLE (
    id uuid,
    shop_id uuid,
    provider_id text,
    kind text,
    document_number text,
    document_date date
  )
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  #variable_conflict use_column
  BEGIN
    IF p_days IS NULL OR p_days < 0 THEN
      RAISE EXCEPTION 'sdi_invoices_without_files: p_days non valido' USING ERRCODE = '22023';
    END IF;
    RETURN QUERY
      SELECT i.id, i.shop_id, i.provider_id, i.kind, i.document_number, i.document_date
        FROM public.sdi_invoices AS i
        JOIN public.shops AS s ON s.id = i.shop_id
       WHERE i.status IN ('sent', 'accepted')
         AND i.files_saved_at IS NULL
         AND i.provider_id IS NOT NULL
         AND NOT s.is_test
         AND (p_days = 0 OR i.issued_at < now() - make_interval(days => p_days))
       ORDER BY i.issued_at NULLS FIRST, i.id;
  END
  $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.sdi_invoices_without_files(int) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.sdi_invoices_without_files(int) TO app_worker;
