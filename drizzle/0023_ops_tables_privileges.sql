-- Permessi delle tabelle operative (08 §Tabelle operative; 07 ADM-009; 02 NEG-012; ADM-T07, nota (2) del piano; 00
-- R-DATI-4). Le tabelle nascono nella migrazione generata 0022, applicata nella stessa transazione: nessun momento le
-- vede con i permessi predefiniti di roles.sql.tpl. Le scrivono solo i comandi della CLI con le credenziali del
-- proprietario (ops:record-backup e ops:record-restore-test di OPS-T01b, ops:record-host-metrics di OPS-T04); app_user
-- le legge per la pagina Sistema del pannello; app_worker non ha nessun permesso.
REVOKE ALL ON public.ops_backup_runs FROM app_user, app_worker;
--> statement-breakpoint
REVOKE ALL ON public.ops_host_metrics FROM app_user, app_worker;
--> statement-breakpoint
GRANT SELECT ON public.ops_backup_runs TO app_user;
--> statement-breakpoint
GRANT SELECT ON public.ops_host_metrics TO app_user;
