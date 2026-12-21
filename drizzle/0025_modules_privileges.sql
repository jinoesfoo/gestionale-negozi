-- Permessi del catalogo dei moduli (04 MOD-001; 02 NEG-012; MOD-T01, nota (3) del piano; 00 R-DATI-4). La tabella
-- nasce nella migrazione generata 0024, applicata nella stessa transazione: nessun momento la vede con i permessi
-- predefiniti di roles.sql.tpl. La scrive solo src/migrate.ts con le credenziali del proprietario (syncModules);
-- app_user e app_worker la leggono e basta.
REVOKE ALL ON public.modules FROM app_user, app_worker;
--> statement-breakpoint
GRANT SELECT ON public.modules TO app_user, app_worker;
