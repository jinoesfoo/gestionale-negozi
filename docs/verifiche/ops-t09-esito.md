# OPS-T09 — Esito della lista di controllo

Lista: `docs/verifiche/ops-t09.md`. Eseguita dal 21/12/2026. Gli esiti dei passi dell'utente sono scritti sotto sua dettatura (risposte e schermate mandate a Claude, senza il DSN).

## A. Fase test

| # | Esito |
|---|---|
| A1 | Come atteso (21/12/2026, fase test). Lint verde; typecheck rosso solo perché manca il modulo `@/server/ops/security-headers`. `pnpm test`: 16 test falliti e 5536 passati, solo nei test nuovi o cambiati di `proxy.test.ts`, `workflows.test.ts` e `dependabot.test.ts`, per il codice che manca; il file `security-headers.test.ts` non si carica, perché il modulo non c'è. |
| A2 | Come atteso (21/12/2026, fase test): 14 test falliti e 89 passati su 103, i 14 tutti in `security-headers.spec.ts` (la CSP non c'è ancora); passano le prove di `cookies.spec.ts` e tutti gli altri end-to-end. |
| A3 | Come atteso (21/12/2026, fase test), su una copia temporanea dei tre file fuori dal progetto: `pnpm audit --audit-level high` con le dipendenze di sviluppo esce con 1 (le tre segnalazioni di `cross-spawn`: una critica e due alte); con `audit.ignore` e i tre id GHSA in `pnpm-workspace.yaml` esce con 0 e le conta come ignorate. Annotato nella specifica 08 (esiti dei [VERIFICA] di OPS-T09). |

## B. Fase codice, in locale

| # | Esito |
|---|---|
| B1 | Riuscito (21/12/2026): `pnpm lint` e `pnpm typecheck` verdi; `pnpm test` 167 file, 5565 test su 5565. |
| B2 | Riuscito (21/12/2026): `bash .claude/hooks/gabbia.sh test:e2e` → 103 test su 103, compresi i 14 di `security-headers.spec.ts` e i 4 di `cookies.spec.ts`. Prima, nei giri con il codice nuovo, fallivano sempre 6 prove, la prima di ogni processo di Playwright (admin-shops:171, auth-factors:221, billing-checkout:131, cookies:155, invites:308, login-limits-passkey:245): subito dopo il collegamento di `next dev` la pagina si ricaricava più volte, e il modulo di login si inviava da solo prima dell'idratazione. Fallivano allo stesso modo anche con il proxy di prima (`src/proxy.ts` del commit `599542c`, senza intestazioni), quindi non dipendevano dal codice del compito. Dopo aver cancellato la cache di sviluppo di Next.js (`.next/dev`, la cache di Turbopack, 1,3 GB, fuori da git: si rigenera da sola) un giro ha dato 102 su 103: ADM-013 (`admin-shops.spec.ts:369`) è rimasto su `/sicurezza` dopo il clic su «Esci» fino al tempo massimo, probabilmente per la prima compilazione delle pagine a cache vuota; era passato in tutti i giri precedenti. Il giro dopo, senza modifiche, 103 su 103. Nota nella specifica 08 (note della fase codice di OPS-T09). |
| B3 | Riuscito (21/12/2026): `pnpm audit --prod --audit-level high` → «No known vulnerabilities found», uscita 0. |
| B4 | Riuscito (21/12/2026), con una precisazione da decidere con l'utente. Nei blocchi del punto 4 di FON-T07b nessuna riga scrive un segnaposto per `SENTRY_DSN`, `STRIPE_WEBHOOK_SECRET` e `STRIPE_PORTAL_CONFIGURATION_ID`: il DSN e il segreto si scrivono con `read -rs`, l'id del portale con il valore di ciascun server. Per `SDI_*` la produzione scrive i valori veri (`SDI_PROVIDER=openapi`, l'indirizzo e il token con `read -rs`); il server di test scrive invece `SDI_PROVIDER=fake` con i due segnaposto `placeholder-sdi-key` e `placeholder-sdi-url`, perché fino alla partita IVA lì il fornitore è quello finto (BIL-T11): sono i valori veri di quel server, gli stessi scritti il 19/12/2026. I conteggi dicono 23 righe e 23 nomi per `app.env`, 21 per `worker.env`; la data della copia fuori linea di produzione, nella sottosezione OPS-T04, è il 21/12/2026; la riga «Limiti» di FON-T08 dice che le attestazioni firmate sono rinviate dopo la fase 0 (`specs/10-rinviato.md` §8). C'è la sottosezione nuova OPS-T09, con l'eccezione di `pnpm audit` e gli aggiornamenti di Dependabot. Fuori dalle correzioni pianificate resta un «Se il conteggio non è 20» nella sottosezione BIL-T02, che è di joo: segnalato all'utente. |
